import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import * as endpoints from "~/server/api/endpoints";
import { type ApiContext, type ApiEndpoint, runApiRequest } from "~/server/api/handler";
import { openApiDocument } from "~/server/api/openapi";
import {
  applicationSchema,
  createdWebhookEndpointSchema,
  dailyReportSchema,
  instanceSchema,
  partnerListSchema,
  partnerSummarySchema,
  programListSchema,
  webhookEndpointListSchema,
} from "~/server/api/schemas";
import type { ApiScope } from "~/server/api/scopes";
import { createApiToken, listApiTokens, revokeApiToken } from "~/server/api/tokens";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  partners,
  programs,
  sessions,
  settings,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import { encryptChatWebhookUrl } from "~/server/services/webhooks";
import { parseEnv } from "~/server/env";
import { setPartnerStatus } from "~/server/services/partners";
import { addProductImage, removeProductImage } from "~/server/services/product-images";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { pngOf } from "../helpers/images";
import { createTestDatabase } from "../helpers/test-db";

// The Admin API end to end below the router: token checks, scopes, the snake_case wire format
// (checked against the schemas the OpenAPI document is built from), paging, applications and
// change webhooks.

/** The response parsed by its schema, which strips unknown keys: nothing may be stripped. */
async function body<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
  const raw: unknown = await response.json();
  const parsed = schema.parse(raw);
  expect(parsed).toEqual(raw);
  return parsed;
}

/** A session signed in long ago and last renewed on `day`. */
const session = (userId: string, day: string) => ({
  id: `ses_${userId}`,
  userId,
  token: `token_${userId}`,
  expiresAt: new Date("2099-01-01T00:00:00Z"),
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date(day),
});

describe("the Admin API", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let ctx: ApiContext;
  const queued: { name: string; data: object }[] = [];
  let programId = "";
  let fullToken = "";
  const envToken = "e".repeat(40);

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    const env = parseEnv({
      APP_URL: "https://rewards.example.com",
      DATABASE_URL: db.$client.options.connectionString ?? "",
      AUTH_SECRET: "x".repeat(32),
      SMTP_HOST: "smtp.example.com",
      EMAIL_FROM: "Rewards <rewards@example.com>",
      ADMIN_API_TOKEN: envToken,
      ADMIN_API_TOKEN_SCOPES: "read:instance",
    });
    ctx = {
      env,
      db,
      jobs: {
        send: async (name, data) => {
          queued.push({ name, data });
          return null;
        },
      },
    };
    await seedUser(db);
    await db.update(settings).set({ businessName: "Acme", websiteUrl: "https://acme.example" });
    programId = await createProgramForTest(db, { name: "Creators" });
    fullToken = (
      await createApiToken(db, {
        name: "Directory",
        scopes: [
          "read:instance",
          "read:programs",
          "read:partners",
          "read:reports",
          "write:applications",
          "write:webhooks",
        ],
        expiresAt: null,
        actorUserId: "usr_owner",
      })
    ).token;
  });

  afterAll(async () => {
    await drop();
  });

  function call(
    scope: ApiScope,
    endpoint: ApiEndpoint,
    init: {
      path?: string;
      method?: string;
      body?: unknown;
      token?: string | null;
      params?: Record<string, string>;
    } = {},
  ) {
    const headers = new Headers({ "content-type": "application/json" });
    const token = init.token === undefined ? fullToken : init.token;
    if (token) headers.set("authorization", `Bearer ${token}`);
    const request = new Request(`https://rewards.example.com/api/v1${init.path ?? "/"}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return runApiRequest({
      ctx,
      request,
      params: init.params ?? {},
      scope,
      endpoint,
      clientIp: () => "203.0.113.9",
    });
  }

  it("turns away missing, unknown and revoked tokens and checks scopes", async () => {
    expect((await call("read:instance", endpoints.getInstance, { token: null })).status).toBe(401);
    expect(
      (await call("read:instance", endpoints.getInstance, { token: "brk_not-a-token" })).status,
    ).toBe(401);
    // A session cookie is no credential here.
    const cookieOnly = await runApiRequest({
      ctx,
      request: new Request("https://rewards.example.com/api/v1/instance", {
        headers: { cookie: "better-auth.session_token=anything" },
      }),
      params: {},
      scope: "read:instance",
      endpoint: endpoints.getInstance,
      clientIp: () => "203.0.113.9",
    });
    expect(cookieOnly.status).toBe(401);

    // The operator's token has only the scopes ADMIN_API_TOKEN_SCOPES gives it.
    expect((await call("read:instance", endpoints.getInstance, { token: envToken })).status).toBe(
      200,
    );
    const denied = await call("read:programs", endpoints.listPrograms, { token: envToken });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "insufficient_scope" } });

    const limited = await createApiToken(db, {
      name: "Reader",
      scopes: ["read:programs"],
      expiresAt: null,
      actorUserId: "usr_owner",
    });
    expect(
      (await call("read:programs", endpoints.listPrograms, { token: limited.token })).status,
    ).toBe(200);
    await revokeApiToken(db, limited.id, "usr_owner");
    expect(
      (await call("read:programs", endpoints.listPrograms, { token: limited.token })).status,
    ).toBe(401);
    expect((await listApiTokens(db)).map((row) => row.name)).not.toContain("Reader");

    const expired = await createApiToken(db, {
      name: "Old",
      scopes: ["read:programs"],
      expiresAt: new Date(Date.now() - 1000),
      actorUserId: "usr_owner",
    });
    expect(
      (await call("read:programs", endpoints.listPrograms, { token: expired.token })).status,
    ).toBe(401);
  });

  it("reports when an owner or admin last used the console, never a partner", async () => {
    await seedUser(db, { id: "usr_admin", email: "admin@example.com", role: "admin" });
    await seedUser(db, { id: "usr_partner", email: "partner@example.com", role: "partner" });
    await db
      .insert(sessions)
      .values([
        session("usr_owner", "2026-03-01T00:00:00Z"),
        session("usr_admin", "2026-03-02T00:00:00Z"),
        session("usr_partner", "2026-03-03T00:00:00Z"),
      ]);
    const instance = await body(await call("read:instance", endpoints.getInstance), instanceSchema);
    expect(instance.last_admin_active_at).toBe("2026-03-02T00:00:00.000Z");
    await db.delete(sessions);
    await db.delete(users).where(inArray(users.id, ["usr_admin", "usr_partner"]));
  });

  it("describes the instance and its programs in snake_case", async () => {
    const instance = await body(await call("read:instance", endpoints.getInstance), instanceSchema);
    expect(instance.product).toEqual({
      name: "Acme",
      website_url: "https://acme.example",
      logo_url: null,
      tagline: null,
      about: null,
      audiences: [],
      images: [],
    });
    expect(instance.partner_agreement).toBeNull();
    expect(instance.last_admin_active_at).toBeNull();

    await db.update(programs).set({ listed: true }).where(eq(programs.id, programId));
    const list = await body(await call("read:programs", endpoints.listPrograms), programListSchema);
    expect(list.programs.find((row) => row.id === programId)).toMatchObject({
      name: "Creators",
      listed: true,
      open: true,
      rate: { type: "percent", bps: 2000 },
      join_url: expect.stringMatching(/^https:\/\/rewards\.example\.com\/join\//),
    });
  });

  it("gives the product page's texts and pictures", async () => {
    const image = await addProductImage(db, {
      mimeType: "image/png",
      bytes: pngOf(1270, 760),
      actorUserId: "usr_owner",
    });
    await db
      .update(settings)
      .set({ tagline: "Rockets for everyone", about: "## Fast", audiences: ["Pilots"] });
    const { product } = await body(
      await call("read:instance", endpoints.getInstance),
      instanceSchema,
    );
    expect(product).toMatchObject({
      tagline: "Rockets for everyone",
      about: "## Fast",
      audiences: ["Pilots"],
      images: [
        {
          url: expect.stringContaining(`https://rewards.example.com/api/brand/images/${image}?v=`),
          caption: null,
          width: 1270,
          height: 760,
        },
      ],
    });
    await removeProductImage(db, image, "usr_owner");
    await db.update(settings).set({ tagline: null, about: null, audiences: [] });
  });

  it("takes applications once per source reference and shows them to the owner", async () => {
    queued.length = 0;
    const application = {
      source: "directory",
      source_ref: "apl_1",
      program_id: programId,
      email: "Robin@Example.com",
      name: "Robin",
      note: "I review productivity apps",
      attributes: [{ label: "Level", value: "Gold", url: "https://directory.example/robin" }],
    };
    const first = await call("write:applications", endpoints.createApplication, {
      body: application,
    });
    expect(first.status).toBe(201);
    const created = await body(first, applicationSchema);
    expect(created).toMatchObject({ status: "pending", created: true });
    const [row] = await db.select().from(partners).where(eq(partners.id, created.partner_id));
    expect(row).toMatchObject({
      email: "robin@example.com",
      userId: null,
      source: "directory",
      sourceRef: "apl_1",
      sourceAttributes: [{ label: "Level", value: "Gold", url: "https://directory.example/robin" }],
    });
    expect(queued).toContainEqual({
      name: "notification",
      data: { type: "partner_applied", partnerId: created.partner_id },
    });

    // A retry answers with the same membership and sends nothing new.
    queued.length = 0;
    const again = await call("write:applications", endpoints.createApplication, {
      body: application,
    });
    expect(again.status).toBe(200);
    expect(await body(again, applicationSchema)).toMatchObject({
      partner_id: created.partner_id,
      created: false,
    });
    expect(queued.filter((job) => job.name === "notification")).toEqual([]);

    // The same person from another source is the membership they already have.
    const other = await call("write:applications", endpoints.createApplication, {
      body: { ...application, source: "elsewhere", source_ref: "x1" },
    });
    expect(await body(other, applicationSchema)).toMatchObject({
      partner_id: created.partner_id,
      created: false,
    });

    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.subjectId, created.partner_id));
    expect(audits.filter((event) => event.type === "application.received")).toHaveLength(1);
  });

  it("refuses what the sender must fix", async () => {
    const base = {
      source: "directory",
      program_id: programId,
      name: "Sam",
    };
    const invalid = await call("write:applications", endpoints.createApplication, {
      body: { ...base, source_ref: "bad", email: "not-an-email", source: "Bad Source" },
    });
    expect(invalid.status).toBe(400);
    const issues = ((await invalid.json()) as { error: { issues: { path: string }[] } }).error
      .issues;
    expect(issues.map((issue) => issue.path).toSorted()).toEqual(["email", "source"]);

    const staff = await call("write:applications", endpoints.createApplication, {
      body: { ...base, source_ref: "staff", email: "owner@example.com" },
    });
    expect(staff.status).toBe(409);
    expect(await staff.json()).toMatchObject({ error: { code: "staff_email" } });

    await db.update(settings).set({ partnerTerms: "Be honest." });
    const instance = await body(await call("read:instance", endpoints.getInstance), instanceSchema);
    const version = instance.partner_agreement?.version ?? "";
    expect(version).not.toBe("");
    const unaccepted = await call("write:applications", endpoints.createApplication, {
      body: {
        ...base,
        source_ref: "terms",
        email: "sam@example.com",
        accepted_terms_version: "old",
      },
    });
    expect(unaccepted.status).toBe(409);
    expect(await unaccepted.json()).toMatchObject({ error: { code: "terms_not_accepted" } });
    const accepted = await call("write:applications", endpoints.createApplication, {
      body: {
        ...base,
        source_ref: "terms",
        email: "sam@example.com",
        accepted_terms_version: version,
      },
    });
    expect(accepted.status).toBe(201);
    await db.update(settings).set({ partnerTerms: null });

    const closed = await createProgramForTest(db, { name: "Closed" });
    await db.update(programs).set({ status: "archived" }).where(eq(programs.id, closed));
    const late = await call("write:applications", endpoints.createApplication, {
      body: { ...base, program_id: closed, source_ref: "late", email: "late@example.com" },
    });
    expect(late.status).toBe(409);
    expect(
      (
        await call("write:applications", endpoints.createApplication, {
          body: { ...base, program_id: "prg_missing", source_ref: "gone", email: "g@example.com" },
        })
      ).status,
    ).toBe(404);
  });

  it("pages partners by last change and follows updated_since", async () => {
    const pageProgram = await createProgramForTest(db, { name: "Paging" });
    const ids: string[] = [];
    for (let index = 0; index < 5; index++) {
      ids.push(await createPartnerForTest(db, pageProgram));
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ program_id: pageProgram, limit: "2" });
      if (cursor) query.set("cursor", cursor);
      const page: z.output<typeof partnerListSchema> = await body(
        await call("read:partners", endpoints.listPartners, { path: `/partners?${query}` }),
        partnerListSchema,
      );
      seen.push(...page.partners.map((row) => row.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(seen.toSorted()).toEqual(ids.toSorted());

    const since = new Date();
    await setPartnerStatus(db, null, ids[2] ?? "", "suspended", "usr_owner");
    const changed = await body(
      await call("read:partners", endpoints.listPartners, {
        path: `/partners?program_id=${pageProgram}&updated_since=${encodeURIComponent(since.toISOString())}`,
      }),
      partnerListSchema,
    );
    expect(changed.partners.map((row) => [row.id, row.status])).toEqual([[ids[2], "suspended"]]);

    const bad = await call("read:partners", endpoints.listPartners, {
      path: "/partners?cursor=bm9wZQ",
    });
    expect(bad.status).toBe(400);
  });

  it("finds one person's memberships by email", async () => {
    const email = "Find.Me@example.com";
    const ids = [
      await createPartnerForTest(db, programId, { email }),
      await createPartnerForTest(db, await createProgramForTest(db, { name: "Second" }), { email }),
    ];
    const found = await body(
      await call("read:partners", endpoints.listPartners, {
        path: "/partners?email=find.me%40example.com",
      }),
      partnerListSchema,
    );
    expect(found.partners.map((row) => row.id).toSorted()).toEqual(ids.toSorted());
    expect(
      (await call("read:partners", endpoints.listPartners, { path: "/partners?email=nobody" }))
        .status,
    ).toBe(400);
  });

  it("summarizes a partner account and reports days", async () => {
    const partnerId = await createPartnerForTest(db, programId, { email: "sum@example.com" });
    const summary = await body(
      await call("read:partners", endpoints.getPartnerSummary, { params: { partnerId } }),
      partnerSummarySchema,
    );
    expect(summary.memberships[0]).toMatchObject({ partner_id: partnerId, status: "approved" });
    expect(
      (await call("read:partners", endpoints.getPartnerSummary, { params: { partnerId: "ptr_x" } }))
        .status,
    ).toBe(404);

    const report = await body(
      await call("read:reports", endpoints.getDailyReport, {
        path: "/reports/daily?from=2026-12-01&to=2026-12-03",
      }),
      dailyReportSchema,
    );
    expect(report.days.map((day) => day.day)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(
      (
        await call("read:reports", endpoints.getDailyReport, {
          path: "/reports/daily?from=2026-01-01&to=2026-12-31",
        })
      ).status,
    ).toBe(400);
  });

  it("manages webhook endpoints and sends thin change events to them", async () => {
    const created = await call("write:webhooks", endpoints.createWebhookEndpointRoute, {
      body: { url: "https://hooks.example.com/rewards", event_types: ["partner.updated"] },
    });
    expect(created.status).toBe(201);
    const endpoint = await body(created, createdWebhookEndpointSchema);
    expect(endpoint.secret).toMatch(/^whsec_/);
    expect(
      (
        await call("write:webhooks", endpoints.createWebhookEndpointRoute, {
          body: { url: "http://localhost/hook" },
        })
      ).status,
    ).toBe(400);
    // An instance may allow private addresses (a service on its own network, a test setup).
    ctx.env.ALLOW_PRIVATE_WEBHOOK_URLS = true;
    const local = await call("write:webhooks", endpoints.createWebhookEndpointRoute, {
      body: { url: "http://host.docker.internal:3111/hooks/x" },
    });
    ctx.env.ALLOW_PRIVATE_WEBHOOK_URLS = false;
    expect(local.status).toBe(201);
    const localEndpoint = await body(local, createdWebhookEndpointSchema);
    expect(
      (
        await call("write:webhooks", endpoints.deleteWebhookEndpointRoute, {
          method: "DELETE",
          params: { endpointId: localEndpoint.id },
        })
      ).status,
    ).toBe(204);
    const list = await body(
      await call("write:webhooks", endpoints.listWebhookEndpoints),
      webhookEndpointListSchema,
    );
    expect(list.endpoints.map((row) => row.id)).toContain(endpoint.id);

    queued.length = 0;
    const partnerId = await createPartnerForTest(db, programId, { approve: false });
    await setPartnerStatus(db, null, partnerId, "approved", "usr_owner");
    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpoint.id));
    expect(deliveries.map((row) => row.payload)).toEqual([
      expect.objectContaining({
        type: "partner.updated",
        data: { partner_id: partnerId, program_id: programId },
      }),
      expect.objectContaining({
        type: "partner.updated",
        data: { partner_id: partnerId, program_id: programId },
      }),
    ]);

    const removed = await call("write:webhooks", endpoints.deleteWebhookEndpointRoute, {
      method: "DELETE",
      params: { endpointId: endpoint.id },
    });
    expect(removed.status).toBe(204);
    expect(
      (
        await call("write:webhooks", endpoints.deleteWebhookEndpointRoute, {
          method: "DELETE",
          params: { endpointId: endpoint.id },
        })
      ).status,
    ).toBe(404);
  });

  it("keeps chat destinations out of the Admin API", async () => {
    // A Slack destination created in the console (its URL is sealed, only a mask stored).
    const [chat] = await db
      .insert(webhookEndpoints)
      .values({
        id: "whe_chat_api",
        kind: "slack",
        url: "https://hooks.slack.com/services/•••",
        urlEncrypted: encryptChatWebhookUrl(
          "x".repeat(32),
          "https://hooks.slack.com/services/T000/B000/secretsegmentvalue",
        ),
        eventTypes: [],
      })
      .returning();
    expect(chat).toBeTruthy();

    const list = await body(
      await call("write:webhooks", endpoints.listWebhookEndpoints),
      webhookEndpointListSchema,
    );
    expect(list.endpoints.map((row) => row.id)).not.toContain(chat?.id);
    expect(JSON.stringify(list)).not.toContain("secretsegmentvalue");

    // Deleting it through the API is a 404, as if it were not there.
    expect(
      (
        await call("write:webhooks", endpoints.deleteWebhookEndpointRoute, {
          method: "DELETE",
          params: { endpointId: chat?.id ?? "" },
        })
      ).status,
    ).toBe(404);
    const [stillThere] = await db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, chat?.id ?? ""));
    expect(stillThere?.kind).toBe("slack");

    // Creating one through the API: `kind` is not accepted there at all.
    const rejected = await call("write:webhooks", endpoints.createWebhookEndpointRoute, {
      body: {
        url: "https://hooks.slack.com/services/T000/B000/secretsegmentvalue",
        kind: "slack",
        event_types: [],
      },
    });
    expect(rejected.status).toBe(400);
    const created = await db
      .select()
      .from(webhookEndpoints)
      .where(
        eq(webhookEndpoints.url, "https://hooks.slack.com/services/T000/B000/secretsegmentvalue"),
      );
    expect(created).toHaveLength(0);

    // And the published document offers no `kind` for webhook endpoints.
    const document = openApiDocument() as {
      paths: Record<
        string,
        {
          post?: {
            requestBody?: {
              content: Record<string, { schema: { properties?: Record<string, unknown> } }>;
            };
          };
        }
      >;
    };
    const properties =
      document.paths["/webhook-endpoints"]?.post?.requestBody?.content["application/json"]?.schema
        .properties ?? {};
    expect(Object.keys(properties)).not.toContain("kind");
  });

  it("publishes an OpenAPI document that covers every endpoint", () => {
    const document = openApiDocument() as {
      paths: Record<string, Record<string, unknown>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(Object.keys(document.paths).toSorted()).toEqual([
      "/applications",
      "/instance",
      "/partners",
      "/partners/{partner_id}",
      "/partners/{partner_id}/account",
      "/partners/{partner_id}/analytics",
      "/partners/{partner_id}/commissions",
      "/partners/{partner_id}/leave",
      "/partners/{partner_id}/materials",
      "/partners/{partner_id}/materials/{material_id}/image",
      "/partners/{partner_id}/payee",
      "/partners/{partner_id}/payouts",
      "/partners/{partner_id}/summary",
      "/programs",
      "/reports/daily",
      "/webhook-endpoints",
      "/webhook-endpoints/{endpoint_id}",
    ]);
    expect(Object.keys(document.components.schemas)).toEqual(
      expect.arrayContaining(["Instance", "Program", "Partner", "Error", "Application"]),
    );
    const text = JSON.stringify(document);
    expect(text).not.toContain("#/$defs/");
    // Every component is a schema of its own, not a reference back to itself.
    for (const [name, schema] of Object.entries(document.components.schemas)) {
      expect.soft({ name, schema }).not.toEqual({
        name,
        schema: { $ref: `#/components/schemas/${name}` },
      });
      expect.soft({ name, schema }).toHaveProperty("schema.type");
    }
    type Operation = {
      requestBody: {
        content: { "application/json": { schema: { properties: object; required: string[] } } };
      };
    };
    const post = document.paths["/applications"]?.post as Operation | undefined;
    const applicationBody = post?.requestBody.content["application/json"].schema ?? {
      properties: {},
      required: [],
    };
    expect(Object.keys(applicationBody.properties)).toEqual(
      expect.arrayContaining(["source_ref", "program_id", "accepted_terms_version"]),
    );
    expect(applicationBody.required).toEqual(
      expect.arrayContaining(["source", "source_ref", "program_id", "email", "name"]),
    );
  });
});
