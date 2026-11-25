import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth, recipientKey } from "~/server/auth/auth";
import type { Database } from "~/server/db/index";
import { settings } from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { parseEnv } from "~/server/env";
import { getSettings } from "~/server/services/queries";
import { createPinnedFetch, guardedLookup } from "~/server/url-safety";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

type Looked = { error: NodeJS.ErrnoException | null; address: unknown; family?: number };

const lookUp = (addresses: string[], options: { all?: boolean } = {}) =>
  new Promise<Looked>((resolve) => {
    guardedLookup(async () => addresses)("rebind.example.test", options, (error, address, family) =>
      resolve({ error, address, family }),
    );
  });

describe("outbound connections (DNS rebinding)", () => {
  it("connects only to public addresses", async () => {
    expect(await lookUp(["93.184.216.34"])).toEqual({
      error: null,
      address: "93.184.216.34",
      family: 4,
    });
    expect((await lookUp(["93.184.216.34", "2606:4700::1"], { all: true })).address).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ]);
    for (const answer of [["127.0.0.1"], ["93.184.216.34", "10.0.0.5"], ["::1"], []]) {
      const { error } = await lookUp(answer);
      expect({ answer, failed: error !== null }).toEqual({ answer, failed: true });
    }
  });

  describe("pinned fetch", () => {
    let server: Server;
    let port: number;

    beforeAll(async () => {
      server = createServer((_request, response) => response.end("internal"));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    it("refuses a public-looking name that resolves to a private address at connect time", async () => {
      // The local server is reachable directly ...
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("internal");
      // ... but not through a name that rebinds to it.
      const pinned = await createPinnedFetch(async () => ["127.0.0.1"]);
      await expect(pinned(`http://rebind.example.test:${port}/`)).rejects.toThrow("fetch failed");
    });
  });
});

describe.skipIf(!hasTestDatabase)("sign-in links and stored secrets", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const sent: EmailMessage[] = [];

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });
  afterAll(async () => {
    await drop();
  });

  it("sends at most 5 sign-in links an hour to one address, whatever its case", async () => {
    const env = parseEnv({
      APP_URL: "http://localhost:3000",
      DATABASE_URL: "postgres://unused",
      AUTH_SECRET: "x".repeat(32),
      SMTP_HOST: "smtp.example.com",
      EMAIL_FROM: "rewards@example.com",
    });
    const auth = createAuth({
      db,
      env,
      mailer: { send: async (message) => void sent.push(message) },
    });
    const request = (email: string) =>
      auth.api.signInMagicLink({ body: { email, callbackURL: "/" }, headers: new Headers() });

    for (let i = 0; i < 5; i++) await request(i % 2 ? "Victim@Example.com" : "victim@example.com");
    await expect(request("victim@example.com")).rejects.toMatchObject({
      statusCode: 429,
    });
    expect(
      sent.filter((message) => message.to.toLowerCase() === "victim@example.com"),
    ).toHaveLength(5);
    // Another address is not affected.
    await request("someone@example.com");
    expect(sent.at(-1)?.to).toBe("someone@example.com");
    // The counters hold a hash, not the address.
    expect(recipientKey("Victim@Example.com")).toBe(recipientKey("victim@example.com"));
    expect(recipientKey("victim@example.com")).not.toContain("victim");
  });

  it("never sends the stored Stripe credentials to the settings page", async () => {
    await db.update(settings).set({
      stripeApiKeyEncrypted: "iv.ciphertext",
      stripeWebhookSecretEncrypted: "iv.ciphertext",
      stripeApiKeyLast4: "abcd",
    });
    const { settings: row } = await getSettings(db);
    expect(row).not.toHaveProperty("stripeApiKeyEncrypted");
    expect(row).not.toHaveProperty("stripeWebhookSecretEncrypted");
    expect(row?.stripeApiKeyLast4).toBe("abcd");
  });
});
