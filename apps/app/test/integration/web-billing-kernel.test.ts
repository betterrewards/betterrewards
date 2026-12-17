import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CanonicalBillingEvent } from "~/server/billing/canonical";
import type { StripeAccount } from "~/server/billing/providers/stripe/account";
import { importCatalog as importStripeCatalog } from "~/server/billing/providers/stripe/catalog";
import { promotionCodePartner } from "~/server/billing/web/attribution";
import {
  importWebCatalog,
  listProviderWebCatalog,
  type WebCatalogProduct,
} from "~/server/billing/web/catalog";
import { webCredentialStore } from "~/server/billing/web/credentials";
import { ingestWebBillingWebhook } from "~/server/billing/web/ingest";
import { buildWebBillingView } from "~/server/billing/web/view";
import type { Database } from "~/server/db/index";
import {
  billingEvents,
  billingProviderConfigs,
  promotionCodes,
  webPrices,
  webProducts,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

type TestEnv = {
  AUTH_SECRET: string;
  PREVIOUS_AUTH_SECRET?: string | undefined;
  PADDLE_API_KEY?: string | undefined;
  PADDLE_WEBHOOK_SECRET?: string | undefined;
};

const ENV: TestEnv = { AUTH_SECRET: "a".repeat(32) };
const JOBS: JobSender = { send: async () => "job" };

const credentials = webCredentialStore({
  provider: "paddle",
  env: (env: TestEnv) => ({
    apiKey: env.PADDLE_API_KEY,
    webhookSecret: env.PADDLE_WEBHOOK_SECRET,
  }),
});

const paddleProduct = (id: string): WebCatalogProduct => ({
  id,
  name: `Paddle ${id}`,
  active: true,
  prices: [
    {
      id: `${id}_price`,
      currency: "usd",
      unitAmount: 2000,
      interval: "month",
      intervalCount: 1,
      active: true,
    },
  ],
});

const bareStripeAccount = (products: Awaited<ReturnType<StripeAccount["listWebCatalog"]>>) =>
  ({ listWebCatalog: async () => products }) as unknown as StripeAccount;

const webhookRequest = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://rewards.example.com/api/webhooks/billing/paddle", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

const verifyWebhook = async ({ body, secret }: { body: string; secret: string }) => {
  if (secret !== "good" || body.includes("bad-signature")) {
    throw new Error("secret detail that must not be echoed");
  }
  return { verified: true };
};

const translateWebhook = (rawEvent: unknown): CanonicalBillingEvent[] => {
  const id = (rawEvent as { id?: unknown }).id;
  if (id === "throw") throw new Error("bad payload");
  return [
    {
      kind: "test",
      provider: "paddle",
      eventId: `paddle:${String(id)}`,
      eventType: "test.event",
      environment: "Sandbox",
    },
  ];
};

describe("shared web billing kernel", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  afterAll(async () => {
    await drop?.();
  });

  describe("credentials", () => {
    it("stores the API key and webhook secret encrypted, with mode and endpoint id", async () => {
      await credentials.save(db, ENV, {
        apiKey: "pdl_live_abcdef1234",
        webhookSecret: "pdl_whsec_secret",
        mode: "live",
        config: { webhookEndpointId: "ep_1" },
        actorUserId: "usr_owner",
      });
      const stored = await credentials.read(db, ENV);
      expect(stored).toMatchObject({
        provider: "paddle",
        apiKey: "pdl_live_abcdef1234",
        apiKeySource: "database",
        apiKeyLast4: "1234",
        webhookSecret: "pdl_whsec_secret",
        webhookSecretSource: "database",
        webhookEndpointId: "ep_1",
        mode: "live",
        source: "database",
        undecryptable: false,
      });
      // The stored row holds no plaintext secret.
      const [row] = await db.select().from(billingProviderConfigs);
      expect(JSON.stringify(row)).not.toContain("pdl_live_abcdef1234");
      expect(JSON.stringify(row)).not.toContain("pdl_whsec_secret");

      // A later save omits the key and keeps it; the secret can be replaced.
      await credentials.save(db, ENV, {
        webhookSecret: "pdl_whsec_rotated",
        actorUserId: "usr_owner",
      });
      expect(await credentials.read(db, ENV)).toMatchObject({
        apiKey: "pdl_live_abcdef1234",
        webhookSecret: "pdl_whsec_rotated",
        mode: "live",
        webhookEndpointId: "ep_1",
      });
    });

    it("lets environment variables override stored values and refuses edits", async () => {
      await credentials.save(db, ENV, {
        apiKey: "pdl_db_key_1234",
        webhookSecret: "pdl_db_secret",
        actorUserId: "usr_owner",
      });
      const managed: TestEnv = {
        ...ENV,
        PADDLE_API_KEY: "pdl_env_key_9999",
        PADDLE_WEBHOOK_SECRET: "pdl_env_secret",
      };
      expect(credentials.managedByEnvironment(managed)).toBe(true);
      expect(await credentials.read(db, managed)).toMatchObject({
        apiKey: "pdl_env_key_9999",
        apiKeySource: "environment",
        apiKeyLast4: "9999",
        webhookSecret: "pdl_env_secret",
        webhookSecretSource: "environment",
        source: "environment",
      });
      await expect(
        credentials.save(db, managed, { apiKey: "new", actorUserId: "usr_owner" }),
      ).rejects.toMatchObject({ code: "managed_by_environment" });
      await expect(credentials.remove(db, managed, "usr_owner")).rejects.toMatchObject({
        code: "managed_by_environment",
      });

      await credentials.remove(db, ENV, "usr_owner");
      expect(await credentials.read(db, ENV)).toMatchObject({
        apiKey: null,
        webhookSecret: null,
        source: "none",
      });
    });

    it("reports secrets that no longer decrypt after AUTH_SECRET changes", async () => {
      await credentials.save(db, ENV, {
        apiKey: "pdl_db_key_1234",
        webhookSecret: "pdl_db_secret",
        actorUserId: "usr_owner",
      });
      expect(await credentials.read(db, { AUTH_SECRET: "b".repeat(32) })).toMatchObject({
        apiKey: null,
        webhookSecret: null,
        source: "none",
        undecryptable: true,
      });
    });
  });

  describe("catalog", () => {
    it("imports each provider's products and deactivates only that provider's missing rows", async () => {
      const result = await importWebCatalog(db, "paddle", [
        paddleProduct("pdl_prod_1"),
        paddleProduct("pdl_prod_2"),
      ]);
      expect(result).toEqual({ products: 2, prices: 2 });
      await importWebCatalog(db, "polar", [
        {
          id: "polar_prod_1",
          name: "Polar Pro",
          active: true,
          prices: [
            {
              id: "polar_price_1",
              currency: "usd",
              unitAmount: 1500,
              interval: null,
              intervalCount: null,
              active: true,
            },
          ],
        },
      ]);
      const before = await db.select().from(webProducts);
      expect(before.find((row) => row.id === "pdl_prod_1")).toMatchObject({
        provider: "paddle",
        active: true,
      });
      expect(before.find((row) => row.id === "polar_prod_1")).toMatchObject({
        provider: "polar",
        active: true,
      });

      // Importing Paddle again without pdl_prod_2 deactivates only pdl_prod_2.
      await importWebCatalog(db, "paddle", [{ ...paddleProduct("pdl_prod_1"), active: false }]);
      const afterPaddle = await db.select().from(webProducts);
      expect(afterPaddle.find((row) => row.id === "pdl_prod_1")?.active).toBe(false);
      expect(afterPaddle.find((row) => row.id === "pdl_prod_2")?.active).toBe(false);
      expect(afterPaddle.find((row) => row.id === "polar_prod_1")?.active).toBe(true);

      const prices = await db.select().from(webPrices);
      expect(prices.find((row) => row.id === "pdl_prod_1_price")?.productId).toBe("pdl_prod_1");
      expect(prices.find((row) => row.id === "polar_price_1")?.productId).toBe("polar_prod_1");

      const paddleCatalog = await listProviderWebCatalog(db, "paddle");
      expect(paddleCatalog.map((product) => product.id).toSorted()).toEqual([
        "pdl_prod_1",
        "pdl_prod_2",
      ]);
      expect(paddleCatalog.find((product) => product.id === "pdl_prod_1")?.prices).toEqual([
        {
          id: "pdl_prod_1_price",
          currency: "usd",
          unitAmount: 2000,
          interval: "month",
          intervalCount: 1,
          active: true,
        },
      ]);
      expect(await listProviderWebCatalog(db, "polar")).toHaveLength(1);
    });

    it("keeps another provider's product when Stripe imports its catalog", async () => {
      await importWebCatalog(db, "paddle", [paddleProduct("pdl_survives")]);
      await importStripeCatalog(
        db,
        bareStripeAccount([
          {
            id: "prod_stripe_1",
            name: "Stripe Pro",
            active: true,
            prices: [
              {
                id: "price_stripe_1",
                currency: "usd",
                unitAmount: 1000,
                interval: null,
                intervalCount: null,
                active: true,
              },
            ],
          },
        ]),
        "usr_owner",
      );
      let rows = await db.select().from(webProducts);
      expect(rows.find((row) => row.id === "pdl_survives")).toMatchObject({
        provider: "paddle",
        active: true,
      });
      expect(rows.find((row) => row.id === "prod_stripe_1")).toMatchObject({
        provider: "stripe",
        active: true,
      });

      // A second Stripe import replaces the Stripe catalog without touching Paddle.
      await importStripeCatalog(
        db,
        bareStripeAccount([
          {
            id: "prod_stripe_2",
            name: "Stripe Team",
            active: true,
            prices: [],
          },
        ]),
        "usr_owner",
      );
      rows = await db.select().from(webProducts);
      expect(rows.find((row) => row.id === "prod_stripe_1")?.active).toBe(false);
      expect(rows.find((row) => row.id === "prod_stripe_2")?.active).toBe(true);
      expect(rows.find((row) => row.id === "pdl_survives")?.active).toBe(true);
      expect(
        await db.select().from(webProducts).where(eq(webProducts.provider, "paddle")),
      ).toHaveLength(1);
    });
  });

  describe("attribution", () => {
    it("maps active promotion-code external ids to their partner", async () => {
      const programId = await createProgramForTest(db, {
        name: "Promo Program",
        webProductIds: [],
      });
      const partnerId = await createPartnerForTest(db, programId, {
        name: "Code Partner",
        email: "code-partner@example.com",
      });
      await db.insert(promotionCodes).values([
        {
          id: "pc_active_1",
          partnerId,
          programId,
          code: "SAVE10",
          externalId: "promo_active_1",
          couponId: "coupon_1",
          origin: "mapped",
          active: true,
        },
        {
          id: "pc_inactive",
          partnerId,
          programId,
          code: "OLD20",
          externalId: "promo_inactive",
          couponId: "coupon_2",
          origin: "mapped",
          active: false,
        },
      ]);
      expect(await promotionCodePartner(db, ["unknown", "promo_active_1"])).toBe(partnerId);
      expect(await promotionCodePartner(db, ["promo_active_1", "unknown"])).toBe(partnerId);
      expect(await promotionCodePartner(db, ["promo_inactive"])).toBeNull();
      expect(await promotionCodePartner(db, [])).toBeNull();
      expect(await promotionCodePartner(db, ["  "])).toBeNull();
    });
  });

  describe("webhook intake", () => {
    it("answers 503 when no secret is configured and records nothing", async () => {
      const response = await ingestWebBillingWebhook({
        request: webhookRequest(JSON.stringify({ id: "evt_1" })),
        provider: "paddle",
        secret: null,
        verify: verifyWebhook,
        translate: translateWebhook,
        db,
        jobs: JOBS,
        env: ENV,
      });
      expect(response.status).toBe(503);
      expect(await db.$count(billingEvents)).toBe(0);
    });

    it("answers 413 over the size limit and 400 on a bad signature without echoing why", async () => {
      const tooLarge = await ingestWebBillingWebhook({
        request: webhookRequest("x".repeat(64)),
        provider: "paddle",
        maxBytes: 16,
        secret: "good",
        verify: verifyWebhook,
        translate: translateWebhook,
        db,
        jobs: JOBS,
        env: ENV,
      });
      expect(tooLarge.status).toBe(413);

      const badSignature = await ingestWebBillingWebhook({
        request: webhookRequest("bad-signature", { "x-signature": "wrong" }),
        provider: "paddle",
        secret: "good",
        verify: verifyWebhook,
        translate: translateWebhook,
        db,
        jobs: JOBS,
        env: ENV,
      });
      expect(badSignature.status).toBe(400);
      const body = await badSignature.text();
      expect(body).toContain("invalid_signature");
      expect(body).not.toContain("secret detail");
      expect(await db.$count(billingEvents)).toBe(0);
    });

    it("applies translated events once and reports duplicates, and 500 on errors so the provider redelivers", async () => {
      const ok = await ingestWebBillingWebhook({
        request: webhookRequest(JSON.stringify({ id: "evt_1" })),
        provider: "paddle",
        secret: "good",
        verify: verifyWebhook,
        translate: translateWebhook,
        db,
        jobs: JOBS,
        env: ENV,
        now: () => new Date("2026-06-10T08:00:00.000Z"),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({
        received: true,
        duplicate: false,
        outcomes: [{ result: "test_received" }],
      });

      const duplicate = await ingestWebBillingWebhook({
        request: webhookRequest(JSON.stringify({ id: "evt_1" })),
        provider: "paddle",
        secret: "good",
        verify: verifyWebhook,
        translate: translateWebhook,
        db,
        jobs: JOBS,
        env: ENV,
      });
      expect(await duplicate.json()).toMatchObject({ received: true, duplicate: true });
      expect(await db.$count(billingEvents)).toBe(1);

      const untranslatable = await ingestWebBillingWebhook({
        request: webhookRequest(JSON.stringify({ id: "throw" })),
        provider: "paddle",
        secret: "good",
        verify: verifyWebhook,
        translate: translateWebhook,
        db,
        jobs: JOBS,
        env: ENV,
      });
      expect(untranslatable.status).toBe(500);

      const broken = await ingestWebBillingWebhook({
        request: webhookRequest(JSON.stringify({ id: "broken" })),
        provider: "paddle",
        secret: "good",
        verify: verifyWebhook,
        translate: () => [
          {
            kind: "transaction.succeeded",
            provider: "paddle",
            eventId: "paddle:broken",
            eventType: "transaction.completed",
            environment: "Sandbox",
            transactionId: "txn_1",
            originalTransactionId: "sub_1",
            customerKey: "paddle:cus_1",
            candidateCustomerKeys: null as unknown as string[],
            paymentKey: "paddle:pay_1",
            productId: "pdl_prod_1",
            amountMinor: 1000,
            currency: "usd",
            occurredAt: new Date("2026-06-10T08:00:00.000Z"),
            attribution: {},
          },
        ],
        db,
        jobs: JOBS,
        env: ENV,
      });
      expect(broken.status).toBe(500);
      const [failed] = await db
        .select()
        .from(billingEvents)
        .where(eq(billingEvents.id, "paddle:broken"));
      expect(failed?.status).toBe("failed");
    });
  });

  describe("setup view", () => {
    it("builds the shared view without exposing secrets", () => {
      const view = buildWebBillingView({
        webhookUrl: "https://rewards.example.com/api/webhooks/billing/paddle",
        credentials: {
          apiKey: "pdl_live_key",
          webhookSecret: "pdl_secret",
          mode: "live",
          source: "database",
          webhookEndpointId: "ep_1",
        },
        requiredEvents: ["transaction.completed"],
        catalog: [paddleProduct("pdl_prod_1")],
        lastEventAt: new Date("2026-06-10T08:00:00.000Z"),
      });
      expect(view).toMatchObject({
        connected: true,
        verified: false,
        mode: "live",
        source: "database",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
        webhookUrl: "https://rewards.example.com/api/webhooks/billing/paddle",
        webhookEndpointManaged: true,
        requiredEvents: ["transaction.completed"],
        lastEventAt: new Date("2026-06-10T08:00:00.000Z"),
      });
      expect(view.catalog).toHaveLength(1);
      expect(JSON.stringify(view)).not.toContain("pdl_live_key");
      expect(JSON.stringify(view)).not.toContain("pdl_secret");
    });
  });
});
