import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { handleFetch } from "~/server/cloudflare";
import { getContext } from "~/server/context";
import type { Database } from "~/server/db/index";
import { settings, users } from "~/server/db/schema/index";
import { getEnv } from "~/server/env";
import type { CloudflareBindings } from "~/server/runtime";
import { createTestDatabase } from "../helpers/test-db";

const AUTH_A = "a".repeat(32);
const AUTH_B = "b".repeat(32);
const EMAIL_FROM = "rewards@example.com";

function bindings(
  databaseUrl: string,
  authSecret: string,
  extra: Record<string, string> = {},
): CloudflareBindings {
  return {
    DATABASE_URL: databaseUrl,
    AUTH_SECRET: authSecret,
    EMAIL_FROM,
    EMAIL_TRANSPORT: "resend",
    RESEND_API_KEY: "re_test",
    ...extra,
  };
}

/** Calls the Cloudflare entry and waits for the work it scheduled after responding. */
async function call(
  app: () => Promise<Response>,
  url: string,
  env: CloudflareBindings,
): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const response = await handleFetch({ fetch: app }, new Request(url), env, {
    waitUntil(promise) {
      pending.push(promise);
    },
  });
  await Promise.allSettled(pending);
  return response;
}

async function appUrlSeen(db: Database): Promise<string | null> {
  const [row] = await db
    .select({ appUrl: settings.appUrlSeen })
    .from(settings)
    .where(eq(settings.id, 1));
  return row?.appUrl ?? null;
}

const ok = async () => new Response("ok");

const readAppUrl = async () => new Response(getEnv().APP_URL);

const readSecret = async () => new Response(getEnv().AUTH_SECRET);

const readSettingsId = async () => {
  const [row] = await getContext()
    .db.select({ id: settings.id })
    .from(settings)
    .where(eq(settings.id, 1));
  return Response.json({ id: row?.id ?? null });
};

const countUsers = async () => Response.json({ count: await getContext().db.$count(users) });

// Each test takes databases of its own (isolated: true): a pooled database comes back under the
// same connection string, and this isolate's memory of it would carry over between tests.
// Each test runs every migration on databases of its own, which takes seconds on a busy machine.
describe(
  "the Cloudflare entry serving several databases from one isolate",
  { timeout: 30_000 },
  () => {
    it("migrates and prepares every database, not only the first one", async () => {
      const first = await createTestDatabase({ migrate: false });
      const second = await createTestDatabase({ migrate: false });
      try {
        const firstResponse = await call(readSettingsId, "https://first.example.com/login", {
          ...bindings(first.url, AUTH_A),
          APP_URL: "https://first.example.com",
        });
        expect(firstResponse.status).toBe(200);
        expect(await firstResponse.json()).toEqual({ id: 1 });

        const secondResponse = await call(readSettingsId, "https://second.example.com/login", {
          ...bindings(second.url, AUTH_B),
          APP_URL: "https://second.example.com",
        });
        expect(secondResponse.status).toBe(200);
        expect(await secondResponse.json()).toEqual({ id: 1 });
      } finally {
        await first.drop();
        await second.drop();
      }
    });

    it("asks the OIDC provider for nothing until a request deals with sign-in", async () => {
      const { url, drop } = await createTestDatabase({ isolated: true });
      const fetched = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response(null, { status: 503 }));
      const env = {
        ...bindings(url, AUTH_A),
        APP_URL: "https://oidc.example.com",
        OIDC_ISSUER: "https://id.example.com",
        OIDC_CLIENT_ID: "client",
        OIDC_CLIENT_SECRET: "secret",
      };
      try {
        await call(readSettingsId, "https://oidc.example.com/r/partner", env);
        expect(fetched).not.toHaveBeenCalled();
        await call(
          async () => {
            await getContext().auth.$context;
            return new Response("ok");
          },
          "https://oidc.example.com/login",
          env,
        );
        expect(fetched).toHaveBeenCalled();
      } finally {
        fetched.mockRestore();
        await drop();
      }
    });

    it("remembers each database's address, uses its own short links, and keeps data separate", async () => {
      const first = await createTestDatabase({ isolated: true });
      const second = await createTestDatabase({ isolated: true });
      try {
        await call(ok, "https://first.example.com/login", bindings(first.url, AUTH_A));
        expect(await appUrlSeen(first.db)).toBe("https://first.example.com");
        expect(await appUrlSeen(second.db)).toBeNull();

        await call(ok, "https://second.example.com/login", bindings(second.url, AUTH_B));
        expect(await appUrlSeen(first.db)).toBe("https://first.example.com");
        expect(await appUrlSeen(second.db)).toBe("https://second.example.com");

        // Short-link requests take the remembered address of their own database.
        const shortFirst = await call(
          readAppUrl,
          "https://go.example.com/api/health",
          bindings(first.url, AUTH_A, { TRACKING_DOMAIN: "go.example.com" }),
        );
        expect(await shortFirst.text()).toBe("https://first.example.com");
        const shortSecond = await call(
          readAppUrl,
          "https://go.example.com/api/health",
          bindings(second.url, AUTH_B, { TRACKING_DOMAIN: "go.example.com" }),
        );
        expect(await shortSecond.text()).toBe("https://second.example.com");

        await first.db.insert(users).values({ id: "usr_isolated", email: "isolated@example.com" });
        const firstCount = await call(
          countUsers,
          "https://first.example.com/login",
          bindings(first.url, AUTH_A),
        );
        expect(await firstCount.json()).toEqual({ count: 1 });
        const secondCount = await call(
          countUsers,
          "https://second.example.com/login",
          bindings(second.url, AUTH_B),
        );
        expect(await secondCount.json()).toEqual({ count: 0 });
      } finally {
        await first.drop();
        await second.drop();
      }
    });

    it("reads the address again on short links until the app was opened", async () => {
      const database = await createTestDatabase({ isolated: true });
      try {
        const shortLink = () =>
          call(
            readAppUrl,
            "https://go.example.com/api/health",
            bindings(database.url, AUTH_A, { TRACKING_DOMAIN: "go.example.com" }),
          );
        // Not opened anywhere yet: the short-link domain has nothing better.
        expect(await (await shortLink()).text()).toBe("https://go.example.com");

        // Opened since through another isolate, which stored the address.
        await database.db
          .update(settings)
          .set({ appUrlSeen: "https://opened.example.com" })
          .where(eq(settings.id, 1));
        expect(await (await shortLink()).text()).toBe("https://opened.example.com");
      } finally {
        await database.drop();
      }
    });

    it("knows the short-link domain saved in the console from the app's address", async () => {
      const database = await createTestDatabase({ isolated: true });
      try {
        const env = bindings(database.url, AUTH_A);
        await call(ok, "https://app.example.com/login", env);
        await database.db.update(settings).set({ trackingDomain: "go.example.com" });
        const short = await call(readAppUrl, "https://go.example.com/ada", env);
        expect(await short.text()).toBe("https://app.example.com");
        const code = await call(readAppUrl, "https://go.example.com/wp-guru", env);
        expect(await code.text()).toBe("https://app.example.com");
        expect(await appUrlSeen(database.db)).toBe("https://app.example.com");
      } finally {
        await database.drop();
      }
    });

    it("parses a separate config when only a secret changes for the same database and app URL", async () => {
      const base = {
        DATABASE_URL: "postgres://unused:unused@hyperdrive.local:5432/db",
        APP_URL: "https://same.example.com",
        EMAIL_FROM,
        EMAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "re_test",
      };
      const first = await call(readSecret, "https://same.example.com/api/health", {
        ...base,
        AUTH_SECRET: AUTH_A,
      });
      const second = await call(readSecret, "https://same.example.com/api/health", {
        ...base,
        AUTH_SECRET: AUTH_B,
      });
      expect(await first.text()).toBe(AUTH_A);
      expect(await second.text()).toBe(AUTH_B);
    });
  },
);
