import { createHash, createVerify } from "node:crypto";
import { WAFFO_REQUIRED_EVENTS, waffoCustomerKey } from "@betterrewards/waffo";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { waffoCredentials } from "~/server/billing/providers/waffo/config";
import { waffoConnector } from "~/server/billing/providers/waffo/connector";
import type { WaffoEnv } from "~/server/billing/providers/waffo/env";
import type { Database } from "~/server/db/index";
import {
  billingEvents,
  billingProviderConfigs,
  commissionEntries,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  webPrices,
  webProducts,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { getAdminOnboardingStatus } from "~/server/services/onboarding";
import { mapPromotionCode, syncPromotionCode } from "~/server/services/partners";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import {
  fakeWaffoApi,
  WAFFO_API_KEY,
  WAFFO_MERCHANT,
  WAFFO_PLATFORM_KEY,
  WAFFO_STORE,
  waffoChargeback,
  waffoEvent,
  waffoPaid,
  waffoRefunded,
  type WaffoSale,
  waffoSigner,
  waffoSubscriptionEvent,
} from "../fixtures/waffo";
import { CLICK_ENV } from "../helpers/clicks";
import { at, NOW } from "../helpers/clock";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf } from "../helpers/ledger";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { postWebBillingWebhook } from "../helpers/web-billing";

const DAY = 24 * 60 * 60 * 1000;
const JOBS: JobSender = { send: async () => "job" };
const ENV: WaffoEnv = {
  AUTH_SECRET: "w".repeat(32),
  PREVIOUS_AUTH_SECRET: undefined,
  WAFFO_MERCHANT_ID: undefined,
  WAFFO_PRIVATE_KEY: undefined,
  WAFFO_STORE_ID: undefined,
  WAFFO_MODE: undefined,
  WAFFO_WEBHOOK_PUBLIC_KEY: WAFFO_PLATFORM_KEY.publicPem,
};
const DEPS = {
  env: ENV,
  jobs: JOBS,
  appUrl: "https://rewards.example.com",
  canEdit: true,
};

describe("Waffo Pancake billing end-to-end", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let api: ReturnType<typeof fakeWaffoApi>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });
  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
    api = fakeWaffoApi();
    vi.spyOn(globalThis, "fetch").mockImplementation(api.fetchMock);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await drop?.();
  });

  const saveForm = (input: Record<string, unknown> = {}, appUrl = DEPS.appUrl) =>
    waffoConnector.admin.save.run(
      { ...DEPS, db, appUrl },
      { merchantId: WAFFO_MERCHANT, apiKey: WAFFO_API_KEY.privateBase64, ...input },
      "usr_owner",
    );

  async function connect(mode: "sandbox" | "live" = "sandbox") {
    await waffoCredentials.save(db, ENV, {
      apiKey: WAFFO_API_KEY.privateBase64,
      mode,
      config: { merchantId: WAFFO_MERCHANT, storeId: WAFFO_STORE, keyValid: true },
      actorUserId: "usr_owner",
    });
  }

  async function partnerWithClick(
    program: Parameters<typeof createProgramForTest>[1] = {},
    email = "partner@example.com",
  ) {
    const programId = await createProgramForTest(db, {
      name: `Waffo program for ${email}`,
      destinationUrl: "https://saas.example.com/",
      webProductIds: ["PROD_pro", "PROD_life"],
      ...program,
    });
    const partnerId = await createPartnerForTest(db, programId, { name: "Pat", email });
    const [row] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const code = await findActiveCode(db, row?.code ?? "", NOW);
    if (!code) throw new Error("the partner has no active code");
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code,
        source: "snippet",
        landingUrl: "https://saas.example.com/",
        userAgent: "Mozilla/5.0",
        occurredAt: NOW,
      },
    );
    return { programId, partnerId, clickId };
  }

  async function post(event: Record<string, unknown>, now?: Date) {
    return postWebBillingWebhook({
      provider: "waffo",
      body: event,
      signer: waffoSigner,
      db,
      env: ENV,
      jobs: JOBS,
      ...(now ? { now } : {}),
    });
  }
  async function outcomes(event: Record<string, unknown>): Promise<unknown[]> {
    const response = await post(event);
    expect(response.status).toBe(200);
    return ((await response.json()) as { outcomes: unknown[] }).outcomes;
  }
  const ledger = async (partnerId: string) =>
    (await ledgerOf(db, { partnerId })).map(
      (row) =>
        `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`,
    );

  /** A payment Waffo's API also knows, so its product and discount code can be read. */
  function sale(paymentId: string, input: Partial<WaffoSale> = {}): WaffoSale {
    api.orders.set(paymentId, { productId: "PROD_pro" });
    return { paymentId, orderId: `ORD_${paymentId}`, ...input };
  }

  it("earns on a one-time order without its tax, and stores no email address", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const one = sale("PAY_one", { clickId });
    api.orders.set("PAY_one", { productId: "PROD_life", oneTime: true });
    expect(await outcomes(waffoPaid("order.completed", one))).toMatchObject([
      { result: "earned", amount: 200, currency: "usd", decision: "new_click" },
    ]);
    expect(await ledger(partnerId)).toEqual(["earning 200 pending"]);
    const [referral] = await db.select().from(referrals);
    expect(referral).toMatchObject({
      partnerId,
      clickId,
      customerKey: waffoCustomerKey("buyer@example.com"),
    });
    const stored = [
      await db.select().from(referrals),
      await db.select().from(billingEvents),
      await db.select().from(commissionEntries),
    ];
    expect(JSON.stringify(stored)).not.toContain("buyer@example.com");

    // Delivered again: nothing changes.
    const again = await post(waffoPaid("order.completed", one));
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(await ledger(partnerId)).toEqual(["earning 200 pending"]);
  });

  it("earns on a subscription's first payment and renewals, once each", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const orderId = "ORD_sub";
    api.orders.set(orderId, { productId: "PROD_pro" });
    expect(
      await outcomes(waffoSubscriptionEvent("subscription.activated", { orderId, clickId })),
    ).toMatchObject([{ result: "ignored", reason: "earned_by_its_payment" }]);
    const first = sale("PAY_first", { orderId, clickId });
    expect(await outcomes(waffoPaid("subscription.payment_succeeded", first))).toMatchObject([
      { result: "earned", amount: 200, decision: "new_click" },
    ]);
    const renewal = sale("PAY_renewal", { orderId, at: at(NOW, 31 * DAY) });
    expect(await outcomes(waffoPaid("subscription.payment_succeeded", renewal))).toMatchObject([
      { result: "earned", amount: 200, decision: "existing" },
    ]);
    expect(await ledger(partnerId)).toEqual(["earning 200 pending", "earning 200 pending"]);

    expect(
      await outcomes(
        waffoSubscriptionEvent("subscription.canceled", { orderId, at: at(NOW, 40 * DAY) }),
      ),
    ).toHaveLength(1);
    const [referral] = await db.select().from(referrals);
    expect(referral?.subscriptionEndedAt).toEqual(at(NOW, 40 * DAY));
  });

  it("locks the referral when a free trial starts, and its first payment earns", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const orderId = "ORD_trial";
    api.orders.set(orderId, { productId: "PROD_pro", isInTrial: true });
    expect(
      await outcomes(waffoSubscriptionEvent("subscription.activated", { orderId, clickId })),
    ).toMatchObject([{ result: "skipped", reason: "nothing_paid" }]);
    expect(await db.$count(referrals)).toBe(1);
    const paid = sale("PAY_trial", { orderId, at: at(NOW, 7 * DAY) });
    expect(await outcomes(waffoPaid("subscription.payment_succeeded", paid))).toMatchObject([
      { result: "earned", amount: 200, decision: "existing" },
    ]);
    expect(await ledger(partnerId)).toEqual(["earning 200 pending"]);
  });

  it("credits the promotion code's partner over a click", async () => {
    await connect();
    const clicked = await partnerWithClick();
    const owner = await partnerWithClick({}, "code-owner@example.com");
    await db.insert(promotionCodes).values({
      id: "prc_owner",
      partnerId: owner.partnerId,
      programId: owner.programId,
      code: "SAVECODE",
      externalId: "PMC_owner",
      couponId: "CPN_owner",
      origin: "mapped",
      active: true,
    });
    const discounted = sale("PAY_code", { clickId: clicked.clickId, total: "9.68", tax: "1.68" });
    api.orders.set("PAY_code", {
      productId: "PROD_pro",
      discount: { couponId: "CPN_owner", promotionCodeId: "PMC_owner" },
    });
    expect(await outcomes(waffoPaid("subscription.payment_succeeded", discounted))).toMatchObject([
      { result: "earned", amount: 160, decision: "new_promotion_code" },
    ]);
    expect(await ledger(owner.partnerId)).toEqual(["earning 160 pending"]);
    expect(await ledger(clicked.partnerId)).toEqual([]);
    // Product links carry a code and never a click, so this proves that sales are credited.
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      codeSaleDone: true,
      attributionDone: true,
    });
  });

  it("earns only on the program's products", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick({ webProductIds: ["PROD_life"] });
    const other = sale("PAY_other", { clickId });
    expect(await outcomes(waffoPaid("subscription.payment_succeeded", other))).toMatchObject([
      { result: "skipped", reason: "no_commissionable_revenue" },
    ]);
    expect(await ledger(partnerId)).toEqual([]);
  });

  it("asks for the delivery again when Waffo cannot say what was sold", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const event = waffoPaid("order.completed", {
      paymentId: "PAY_late",
      orderId: "ORD_late",
      clickId,
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The payment is not readable yet.
    expect((await post(event)).status).toBe(500);
    // Waffo's API is down.
    api.fail = { path: "/v1/graphql", status: 503 };
    expect((await post(event)).status).toBe(500);
    expect(await ledger(partnerId)).toEqual([]);
    api.fail = null;
    api.orders.set("PAY_late", { productId: "PROD_life", oneTime: true });
    expect(await outcomes(event)).toMatchObject([{ result: "earned", amount: 200 }]);
    expect(await ledger(partnerId)).toEqual(["earning 200 pending"]);
  });

  it("reverses the refunded share, adds refunds up and never exceeds the payment", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const paid = sale("PAY_refund", { clickId });
    await outcomes(waffoPaid("subscription.payment_succeeded", paid));
    await outcomes(waffoRefunded("REF_1", paid, "2.42"));
    expect((await ledgerOf(db, { partnerId })).reduce((sum, row) => sum + row.amount, 0)).toBe(160);
    await outcomes(waffoRefunded("REF_2", paid, "2.42"));
    expect((await ledgerOf(db, { partnerId })).reduce((sum, row) => sum + row.amount, 0)).toBe(120);

    // The test environment has once reported a refund larger than the payment.
    const whole = sale("PAY_whole", { clickId, email: "second@example.com" });
    await outcomes(waffoPaid("subscription.payment_succeeded", whole));
    await outcomes(waffoRefunded("REF_3", whole, "98.00"));
    const rows = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "waffo:PAY_whole"));
    expect(rows.map((row) => row.state)).toEqual(["void"]);
  });

  it("reverses a chargeback and restores it when the case is won, in either cycle", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const total = async () =>
      (await ledgerOf(db, { partnerId }))
        .filter((row) => row.state !== "void")
        .reduce((sum, row) => sum + row.amount, 0);
    const paid = sale("PAY_dispute", { clickId });
    await outcomes(waffoPaid("subscription.payment_succeeded", paid));
    expect(await total()).toBe(200);
    await outcomes(
      waffoChargeback("chargeback.filed", paid, { id: "CBK_1", status: "Action required" }),
    );
    expect(await total()).toBe(0);
    expect(
      await outcomes(
        waffoChargeback("chargeback.updated", paid, { id: "CBK_1", status: "Under review" }),
      ),
    ).toMatchObject([{ result: "ignored", reason: "dispute_not_returned" }]);
    expect(await total()).toBe(0);
    await outcomes(waffoChargeback("chargeback.updated", paid, { id: "CBK_1", status: "Won" }));
    expect(await total()).toBe(200);

    // The buyer's bank opens a second cycle, which is won as well.
    const second = { id: "CBK_2", lifeCycle: "SECOND_CYCLE" };
    await outcomes(
      waffoChargeback("chargeback.filed", paid, { ...second, status: "Second cycle" }),
    );
    expect(await total()).toBe(0);
    await outcomes(waffoChargeback("chargeback.updated", paid, { ...second, status: "Won" }));
    expect(await total()).toBe(200);
  });

  it("drops events of other stores and environments, and only acknowledges test events", async () => {
    await connect();
    const { partnerId, clickId } = await partnerWithClick();
    const event = waffoPaid("order.completed", sale("PAY_x", { clickId }));
    for (const foreign of [
      { ...event, storeId: "STO_someone_else" },
      { ...event, mode: "prod" },
    ]) {
      expect((await post(foreign)).status).toBe(200);
    }
    expect(await db.$count(billingEvents)).toBe(0);
    expect(await ledger(partnerId)).toEqual([]);

    const ping = waffoEvent("order.completed", "PAY_ping", {
      productName: "[TEST] Webhook Verification",
      amount: "0.00",
      buyerEmail: "test@example.com",
      currency: "USD",
    });
    expect((await post(ping)).status).toBe(200);
    expect(await db.$count(commissionEntries)).toBe(0);
    expect(await waffoConnector.connection(db, ENV)).toMatchObject({ verified: true });
  });

  it("does not accept test-signed sales on a live store", async () => {
    await connect("live");
    const { partnerId, clickId } = await partnerWithClick();
    // The override replaces the live key here, so this delivery is signed as live but says test.
    const event = waffoPaid("order.completed", sale("PAY_test_on_live", { clickId }));
    expect((await post(event)).status).toBe(200);
    expect(await ledger(partnerId)).toEqual([]);
    const live = await outcomes({ ...event, mode: "prod" });
    expect(live).toMatchObject([{ result: "earned", amount: 200 }]);
  });

  it("refuses unsigned, tampered and stale deliveries, and any before it is connected", async () => {
    const event = waffoPaid("order.completed", sale("PAY_security"));
    expect((await post(event)).status).toBe(503);
    await connect();
    const send = (headers: Record<string, string>) =>
      postWebBillingWebhook({
        provider: "waffo",
        body: event,
        db,
        env: ENV,
        jobs: JOBS,
        headers,
      });
    expect((await send({})).status).toBe(400);
    const signature = await waffoSigner({
      body: JSON.stringify({ ...event, id: "PAY_changed" }),
      secret: "",
      webhookId: "",
      timestamp: Math.floor(Date.now() / 1000),
    });
    expect((await send(signature)).status).toBe(400);
    expect((await post(event, new Date(Date.now() - 60 * 60_000))).status).toBe(400);
    expect(await db.$count(billingEvents)).toBe(0);
  });

  it("connects a store: checks the key, creates the webhook, imports products, disconnects", async () => {
    expect(await saveForm()).toEqual({ ok: true, mode: "sandbox", webhook: "created" });
    // Every request is signed over its path, time and body.
    for (const { path, body, headers } of api.calls) {
      const timestamp = headers.get("x-timestamp") ?? "";
      const hash = createHash("sha256").update(JSON.stringify(body)).digest("base64");
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`POST\n${path}\n${timestamp}\n${hash}`);
      expect(
        verifier.verify(WAFFO_API_KEY.publicPem, headers.get("x-signature") ?? "", "base64"),
      ).toBe(true);
    }
    const url = "https://rewards.example.com/api/webhooks/billing/waffo";
    const [webhook] = [...api.webhooks.values()];
    expect(webhook).toMatchObject({
      url,
      channel: "http",
      testMode: true,
      events: [...WAFFO_REQUIRED_EVENTS],
    });

    const view = await waffoConnector.admin.view({ ...DEPS, db });
    expect(view).toMatchObject({
      connected: true,
      verified: true,
      mode: "sandbox",
      webhookEndpointManaged: true,
      account: { merchantId: WAFFO_MERCHANT, storeId: WAFFO_STORE },
    });
    const [row] = await db.select().from(billingProviderConfigs);
    for (const shown of [view, row]) {
      expect(JSON.stringify(shown)).not.toContain(WAFFO_API_KEY.privateBase64);
    }
    const products = await db.select().from(webProducts);
    expect(products.map(({ id }) => id).toSorted()).toEqual(["PROD_life", "PROD_pro"]);
    const prices = await db.select().from(webPrices).where(eq(webPrices.productId, "PROD_pro"));
    expect(prices).toMatchObject([{ id: "PROD_pro_usd", currency: "usd", unitAmount: 1000 }]);

    // Saving again keeps the one webhook, and brings back events someone removed.
    api.webhooks.set(webhook!.id, { ...webhook!, events: ["order.completed"] });
    expect(await saveForm()).toMatchObject({ webhook: "exists" });
    expect([...api.webhooks.values()]).toMatchObject([
      { id: webhook!.id, events: [...WAFFO_REQUIRED_EVENTS] },
    ]);
    expect(await waffoConnector.admin.test({ ...DEPS, db })).toEqual({ ok: true, mode: "sandbox" });

    await waffoConnector.admin.disconnect({ ...DEPS, db }, "usr_owner");
    expect(api.webhooks.size).toBe(0);
    expect(await waffoConnector.connection(db, ENV)).toMatchObject({ connected: false });
    await expect(waffoConnector.admin.test({ ...DEPS, db })).rejects.toMatchObject({
      code: "not_configured",
    });
  });

  it("takes the environment from the key, and makes its own webhook for it", async () => {
    await saveForm();
    api.environment = "prod";
    expect(await saveForm({ mode: "sandbox" })).toMatchObject({ mode: "live", webhook: "created" });
    expect([...api.webhooks.values()].map(({ testMode }) => testMode)).toEqual([true, false]);
  });

  it("refuses a wrong key, merchant or store and saves nothing", async () => {
    await expect(saveForm({ apiKey: "not a key" })).rejects.toMatchObject({ code: "invalid_key" });
    await expect(saveForm({ merchantId: "MER_other" })).rejects.toMatchObject({
      code: "invalid_key",
    });
    await expect(saveForm({ storeId: "STO_other" })).rejects.toMatchObject({
      code: "unknown_store",
    });
    api.stores.push({ id: "STO_second", name: "Second" });
    await expect(saveForm()).rejects.toMatchObject({ code: "unknown_store" });
    api.fail = { path: "/v1/graphql", status: 503 };
    await expect(saveForm()).rejects.toMatchObject({ code: "provider_unreachable" });
    expect(await db.$count(billingProviderConfigs)).toBe(0);
    api.fail = null;
    expect(await saveForm({ storeId: "STO_second" })).toMatchObject({ ok: true });
  });

  it("keeps the key when the webhook cannot be created", async () => {
    expect(await saveForm({}, "http://localhost:3000")).toMatchObject({
      webhook: "needs_public_url",
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    api.fail = { path: "store/add-webhook", status: 403 };
    expect(await saveForm()).toMatchObject({ webhook: "failed" });
    // Connected, but nothing proves that events arrive.
    expect(await waffoConnector.connection(db, ENV)).toMatchObject({
      connected: true,
      verified: false,
    });
  });

  it("runs from the environment and refuses to edit it", async () => {
    const env: WaffoEnv = {
      ...ENV,
      WAFFO_MERCHANT_ID: WAFFO_MERCHANT,
      WAFFO_PRIVATE_KEY: WAFFO_API_KEY.privateBase64,
      WAFFO_STORE_ID: WAFFO_STORE,
      WAFFO_MODE: "live",
    };
    expect(await waffoConnector.connection(db, env)).toEqual({
      connected: true,
      verified: true,
      mode: "live",
    });
    // Without the store there is nothing to follow.
    expect(
      await waffoConnector.connection(db, { ...env, WAFFO_STORE_ID: undefined }),
    ).toMatchObject({ connected: false });
    await expect(
      waffoConnector.admin.save.run(
        { ...DEPS, db, env },
        { merchantId: WAFFO_MERCHANT, apiKey: WAFFO_API_KEY.privateBase64 },
        "usr_owner",
      ),
    ).rejects.toMatchObject({ code: "managed_by_environment" });
  });

  it("gives each partner a code of the program's coupon, turns it off and on, and maps one", async () => {
    await connect();
    const issuer = await waffoConnector.promotionCodes({ db, env: ENV });
    if (!issuer) throw new Error("Waffo did not offer promotion codes");
    const programId = await createProgramForTest(
      db,
      {
        name: "Discount program",
        discount: { bps: 2000, duration: "repeating", months: 12 },
        webProductIds: ["PROD_pro"],
      },
      { promotions: issuer },
    );
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    const coupon = api.coupons.get(program?.couponId ?? "");
    expect(coupon?.request).toMatchObject({
      storeId: WAFFO_STORE,
      discount: { type: "percentage", percentOff: 20 },
      duration: "repeating",
      durationInPeriods: 12,
      productIds: ["PROD_pro"],
    });

    const partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Code Partner", email: "code@example.com" },
      { promotions: issuer },
    );
    const row = async () =>
      (await db.select().from(promotionCodes).where(eq(promotionCodes.partnerId, partnerId)))[0]!;
    const created = await row();
    expect(created).toMatchObject({ origin: "created", active: true });
    expect(api.codes.get(created.externalId)).toMatchObject({
      code: created.code.toUpperCase(),
      couponId: coupon?.id,
      active: true,
    });
    expect(await issuer.isPromotionCodeTaken(created.code.toLowerCase())).toBe(true);

    await syncPromotionCode(db, issuer, created, false);
    expect(await issuer.promotionCodeActive(created.externalId)).toBe(false);
    expect(await issuer.isPromotionCodeTaken(created.code)).toBe(false);
    // Turning a code off is final in Waffo: the same text comes back under a new id.
    expect(await syncPromotionCode(db, issuer, created, true)).toBe(true);
    const reopened = await row();
    expect(reopened).toMatchObject({ code: created.code, active: true });
    expect(reopened.externalId).not.toBe(created.externalId);
    expect(await issuer.promotionCodeActive(reopened.externalId)).toBe(true);

    // The coupon's own code, made in Waffo's dashboard, can be a partner's code too.
    const own = coupon!.defaultPromotionCodeId!;
    expect(await issuer.retrievePromotionCode(own)).toEqual({
      id: own,
      code: coupon!.code,
      couponId: coupon!.id,
    });
    const found = await issuer.findPromotionCodes([coupon!.code!.toLowerCase(), "MISSING"]);
    expect([...found.entries()]).toEqual([
      [coupon!.code!.toLowerCase(), { id: own, code: coupon!.code, couponId: coupon!.id }],
    ]);
    const mappedPartner = await createPartnerForTest(db, programId, {
      name: "Mapped",
      email: "mapped@example.com",
    });
    await mapPromotionCode(db, issuer, mappedPartner, own, "usr_owner");
    const [mapped] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, mappedPartner));
    expect(mapped).toMatchObject({ externalId: own, origin: "mapped", couponId: coupon!.id });
  });

  it("refuses code texts Waffo would refuse", async () => {
    await connect();
    const issuer = await waffoConnector.promotionCodes({ db, env: ENV });
    await expect(
      issuer!.createPromotionCode({ couponId: "CPN_1", code: "a_b", metadata: {} }),
    ).rejects.toMatchObject({ code: "invalid_code" });
  });
});
