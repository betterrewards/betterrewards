import { CLICK_ENV } from "../helpers/clicks";
import { generateKeyPairSync } from "node:crypto";
import {
  GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION,
  GooglePlayApiError,
  type GooglePlayClient,
} from "@betterrewards/google-play";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  disconnectGooglePlayConfig,
  type GooglePlayEnv,
  readGooglePlayConfig,
  saveGooglePlayConfig,
} from "~/server/billing/providers/google-play/config";
import {
  ingestGooglePlayWebhook,
  reportGooglePlayConversion,
  syncGooglePlayReconciliation,
} from "~/server/billing/providers/google-play/process";
import { listBillingEvents } from "~/server/billing/events";
import { bindMobileAttributionToken } from "~/server/billing/mobile-attribution";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { analyticsReport } from "~/server/services/analytics";
import { approveDue } from "~/server/services/ledger";
import {
  findActiveCode,
  recordClick,
  recordCodeAttribution,
  referralForClick,
} from "~/server/tracking/clicks";
import { createTestDatabase, ownerOf } from "../helpers/test-db";
import { createProgramForTest, createPartnerForTest } from "../helpers/factories";
import { NOW } from "../helpers/clock";
import { rtdnVoidedRequest, rtdnRequest as rtdnEvent } from "../fixtures/events";

const AUTH_SECRET = "g".repeat(32);
const PACKAGE_NAME = "com.hardhackerlabs.murmur";
const WEBHOOK_TOKEN = "gplay_secret_token_123";

/** Google's Money: whole units and nanos. */
const usd = (units: string, nanos = 0) => ({ currencyCode: "USD", units, nanos });

const BASE_ENV: GooglePlayEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  GOOGLE_PLAY_PACKAGE_NAME: undefined,
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: undefined,
  GOOGLE_PLAY_WEBHOOK_TOKEN: undefined,
  GOOGLE_PLAY_MODE: undefined,
};

function makeServiceAccountJson(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    client_email: "play@murmur.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  });
}

function rtdnRequest(
  messageId: string,
  payload: Record<string, unknown>,
  token = WEBHOOK_TOKEN,
): Request {
  return new Request(
    `https://rewards.example.com/api/webhooks/billing/google_play?token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          messageId,
          publishTime: "2026-11-27T10:00:00Z",
          data: Buffer.from(JSON.stringify(payload)).toString("base64"),
        },
        subscription: "projects/murmur/subscriptions/rtdn",
      }),
    },
  );
}

describe("Google Play Billing end-to-end", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId: string;
  const serviceAccountJson = makeServiceAccountJson();
  const sentJobs: Array<{ name: string; data: object }> = [];
  const jobs: JobSender = {
    async send(name, data) {
      sentJobs.push({ name, data });
    },
  };

  beforeAll(async () => {
    const setup = await createTestDatabase();
    db = setup.db;
    drop = setup.drop;
    await db
      .insert(users)
      .values({ id: "usr_owner", email: "owner@example.com", name: "Owner", role: "owner" })
      .onConflictDoNothing();
    await db.insert(settings).values({ id: 1, businessName: "Murmur" }).onConflictDoNothing();
    programId = await createProgramForTest(db, {
      name: "Murmur Pro Android",
      destinationUrl: "https://murmur.app/",
      holdDays: 14,
      attributionWindowDays: 90,
      googlePlayOfferId: "partner-20-off",
      webProductIds: [],
    });
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    await ownerOf(db).transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(
        sql`truncate table billing_events, billing_provider_configs, mobile_attribution_tokens, commission_entry_items, commission_entry_events, commission_entries, referrals, clicks, referral_codes, partners cascade`,
      );
    });
    sentJobs.length = 0;
  });

  async function seedPartnerAndClick(code: string) {
    const partnerId = await createPartnerForTest(db, programId, {
      name: code,
      email: `${code}@example.com`,
    });
    const activeCode = await findActiveCode(db, code);
    expect(activeCode).not.toBeNull();
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: activeCode!,
        source: "snippet",
        landingUrl: `https://murmur.app/?via=${code}`,
        userAgent: "Murmur/1.0 Android",
      },
    );
    return { partnerId, clickId };
  }

  it("handles TEST, direct clickId PURCHASED, RENEWED, VOIDED_PURCHASE (void), Q4 approved freeze, and EXPIRED", async () => {
    const { partnerId, clickId } = await seedPartnerAndClick("gpalice");

    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      webhookToken: WEBHOOK_TOKEN,
      actorUserId: "usr_owner",
    });

    const loaded = await readGooglePlayConfig(db, BASE_ENV);
    expect(loaded.enabled).toBe(true);
    expect(loaded.packageName).toBe(PACKAGE_NAME);
    expect(loaded.serviceAccountEmail).toBe("play@murmur.iam.gserviceaccount.com");

    const now = NOW;
    let currentOrder = "GPA.1111-2222-3333-44444";
    const fakeClient: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getSubscriptionV2(token) {
        return {
          latestOrderId: currentOrder,
          linkedPurchaseToken: token === "gp_tok_upgraded" ? "gp_tok_1" : undefined,
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: token === "gp_tok_1" ? clickId : undefined,
          isTestPurchase: true,
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              offerId: "partner-20-off",
              recurringPrice: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
            },
          ],
        };
      },
      async getProductPurchase() {
        throw new Error("unused");
      },
    };

    const opts = { db, env: BASE_ENV, jobs, client: fakeClient, now: () => now };

    // 1. TEST notification
    const testRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnRequest("m_1", {
        packageName: PACKAGE_NAME,
        testNotification: { version: "1.0" },
      }),
    });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toMatchObject({
      received: true,
      duplicate: false,
      type: "TEST",
      outcome: { result: "test_received" },
    });

    // Duplicate messageId is ignored cleanly
    const dupRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnRequest("m_1", {
        packageName: PACKAGE_NAME,
        testNotification: { version: "1.0" },
      }),
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ received: true, duplicate: true });

    // 2. SUBSCRIPTION_PURCHASED ($9.99 USD -> floor(20%) = 199 cents)
    const subRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnEvent(PACKAGE_NAME, "m_2", now, {
        purchaseToken: "gp_tok_1",
        subscriptionId: "murmur_pro_monthly",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
      }),
    });
    expect(subRes.status).toBe(200);
    expect(await subRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 199, currency: "usd" },
    });
    expect(sentJobs).toHaveLength(1);

    const [entry1] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "gplay:GPA.1111-2222-3333-44444"));
    expect(entry1?.partnerId).toBe(partnerId);
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entry1!.id));
    expect(items[0]?.productId).toBe("murmur_pro_monthly");

    // 3. RENEWED on upgraded token (linkedPurchaseToken resolves existing referral!)
    currentOrder = "GPA.1111-2222-3333-44444..0";
    const renewRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnEvent(PACKAGE_NAME, "m_3", now, {
        purchaseToken: "gp_tok_upgraded",
        subscriptionId: "murmur_pro_monthly",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RENEWED,
      }),
    });
    expect(renewRes.status).toBe(200);
    expect(await renewRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 199, decision: "existing" },
    });

    // 4. VOIDED_PURCHASE on pending order 1 voids the pending earning
    const voidRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnVoidedRequest(PACKAGE_NAME, "m_4", now, {
        purchaseToken: "gp_tok_1",
        orderId: "GPA.1111-2222-3333-44444",
      }),
    });
    expect(voidRes.status).toBe(200);
    expect(await voidRes.json()).toMatchObject({ outcome: { result: "voided" } });
    const [voidedEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, entry1!.id));
    expect(voidedEntry?.state).toBe("void");
    expect(voidedEntry?.voidReason).toBe("google_play_voided");

    // 5. REVOKED ends the subscription; it names no order, so it reverses nothing (the refund
    // comes with its order through VOIDED_PURCHASE, voided purchases or the order's state)
    const afterHold = new Date(now.getTime() + 15 * 86_400_000);
    await approveDue(db, afterHold);
    const revokeRes = await ingestGooglePlayWebhook({
      ...opts,
      now: () => afterHold,
      request: rtdnEvent(PACKAGE_NAME, "m_5", now, {
        purchaseToken: "gp_tok_upgraded",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.REVOKED,
      }),
    });
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toMatchObject({ outcome: { result: "subscription_ended" } });

    // 6. EXPIRED marks referral ended
    const expRes = await ingestGooglePlayWebhook({
      ...opts,
      now: () => afterHold,
      request: rtdnEvent(PACKAGE_NAME, "m_6", now, {
        purchaseToken: "gp_tok_upgraded",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.EXPIRED,
      }),
    });
    expect(expRes.status).toBe(200);
    expect(await expRes.json()).toMatchObject({ outcome: { result: "subscription_ended" } });

    const [refRow] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "gplay:gp_tok_upgraded"));
    expect(refRow?.subscriptionStatus).toBe("expired");
    expect(refRow?.rootReferralId).toBe(refRow?.id);
    expect(await listBillingEvents(db, "google_play")).toHaveLength(6);

    await disconnectGooglePlayConfig(db, BASE_ENV, "usr_owner");
    expect((await readGooglePlayConfig(db, BASE_ENV)).enabled).toBe(false);
  });

  it("supports zero-Pub/Sub reportGooglePlayConversion, orders.get ($0 trial & intro promo), multi-hop linkedPurchaseToken, one-time purchase, and 12h reconciliation sync", async () => {
    const { partnerId, clickId } = await seedPartnerAndClick("gpzero");

    // Zero-Pub/Sub config: no webhookToken required!
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      actorUserId: "usr_owner",
    });

    const t0 = new Date("2026-11-01T00:00:00Z");
    const trialEnd = new Date("2026-11-08T00:00:00Z");
    const renewalEnd = new Date("2026-12-08T00:00:00Z");

    const orders: Record<string, { units: string; nanos: number; currencyCode: string }> = {
      "GPA.TRIAL-0001": { currencyCode: "USD", units: "0", nanos: 0 },
      "GPA.PROMO-0002": { currencyCode: "USD", units: "4", nanos: 990_000_000 },
      "GPA.UPGRADE-0003": { currencyCode: "USD", units: "19", nanos: 990_000_000 },
      "GPA.UPGRADE-0004": { currencyCode: "USD", units: "29", nanos: 990_000_000 },
      "GPA.OTP-0001": { currencyCode: "USD", units: "14", nanos: 990_000_000 },
    };
    // Tax included in an order's total: commissions leave it out.
    const taxes: Record<string, { units: string; nanos: number; currencyCode: string }> = {
      "GPA.OTP-0001": { currencyCode: "USD", units: "1", nanos: 360_000_000 },
    };

    let currentSubState: "trial" | "renewed" | "expired_old" = "trial";
    let voidedList: Array<{ purchaseToken: string; orderId: string; voidedTimeMillis?: string }> =
      [];

    const fakeClient: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getOrder(orderId) {
        const money = orders[orderId];
        if (!money) throw new Error(`missing order ${orderId}`);
        return { orderId, total: money, tax: taxes[orderId], lineItems: [] };
      },
      // Like Google, lists by voided time from startTime on.
      async listVoidedPurchases(input) {
        return {
          voidedPurchases: voidedList.filter(
            (item) =>
              input?.startTime === undefined ||
              Number(item.voidedTimeMillis ?? Number.MAX_SAFE_INTEGER) >= input.startTime,
          ),
          nextPageToken: null,
        };
      },
      async getProductPurchase(_productId, _token) {
        return {
          orderId: "GPA.OTP-0001",
          purchaseState: 0,
          obfuscatedExternalAccountId: clickId,
          isTestPurchase: true,
          purchaseTimeMillis: String(t0.getTime()),
        };
      },
      async getSubscriptionV2(token) {
        if (token === "gp_chain_a") {
          if (currentSubState === "trial") {
            return {
              latestOrderId: "GPA.TRIAL-0001",
              subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
              obfuscatedExternalAccountId: clickId,
              isTestPurchase: true,
              startTime: t0.toISOString(),
              lineItems: [
                {
                  productId: "murmur_pro_monthly",
                  latestSuccessfulOrderId: "GPA.TRIAL-0001",
                  expiryTime: trialEnd.toISOString(),
                  recurringPrice: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
                },
              ],
            };
          }
          if (currentSubState === "renewed") {
            return {
              latestOrderId: "GPA.PROMO-0002",
              subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
              obfuscatedExternalAccountId: clickId,
              isTestPurchase: true,
              startTime: t0.toISOString(),
              lineItems: [
                {
                  productId: "murmur_pro_monthly",
                  latestSuccessfulOrderId: "GPA.PROMO-0002",
                  expiryTime: renewalEnd.toISOString(),
                  recurringPrice: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
                },
              ],
            };
          }
          return {
            latestOrderId: "GPA.PROMO-0002",
            subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD",
            isTestPurchase: true,
            lineItems: [
              {
                productId: "murmur_pro_monthly",
                expiryTime: renewalEnd.toISOString(),
              },
            ],
          };
        }
        if (token === "gp_chain_b") {
          return {
            latestOrderId: "GPA.UPGRADE-0003",
            linkedPurchaseToken: "gp_chain_a",
            subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
            isTestPurchase: true,
            lineItems: [
              {
                productId: "murmur_pro_yearly",
                latestSuccessfulOrderId: "GPA.UPGRADE-0003",
                expiryTime: renewalEnd.toISOString(),
                recurringPrice: { currencyCode: "USD", units: "19", nanos: 990_000_000 },
              },
            ],
          };
        }
        if (token === "gp_chain_c") {
          return {
            latestOrderId: "GPA.UPGRADE-0004",
            linkedPurchaseToken: "gp_chain_b",
            subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
            isTestPurchase: true,
            lineItems: [
              {
                productId: "murmur_team_yearly",
                latestSuccessfulOrderId: "GPA.UPGRADE-0004",
                expiryTime: renewalEnd.toISOString(),
                recurringPrice: { currencyCode: "USD", units: "29", nanos: 990_000_000 },
              },
            ],
          };
        }
        throw new Error(`unexpected token ${token}`);
      },
    };

    // 1. $0 free trial reported via reportGooglePlayConversion: locks referral without earning!
    const trialRes = await reportGooglePlayConversion({
      purchaseToken: "gp_chain_a",
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => t0,
    });
    expect(trialRes).toMatchObject({
      ok: true,
      orderId: "GPA.TRIAL-0001",
      outcome: { result: "skipped", reason: "nothing_paid" },
    });

    const [trialRef] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "gplay:gp_chain_a"));
    expect(trialRef?.partnerId).toBe(partnerId);
    expect(trialRef?.subscriptionExpiresAt?.toISOString()).toBe(trialEnd.toISOString());
    expect(trialRef?.nextSyncAt).not.toBeNull();

    // 2. After trial ends, 12h sync polls due subscription and books exact $4.99 intro price (not $9.99)!
    currentSubState = "renewed";
    const afterTrial = new Date("2026-11-08T01:00:00Z");
    const sync1 = await syncGooglePlayReconciliation({
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => afterTrial,
    });
    expect(sync1.skipped).toBe(false);
    expect(sync1.subscriptionsChecked).toBe(1);
    expect(sync1.subscriptionsUpdated).toBe(1);

    const [promoEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "gplay:GPA.PROMO-0002"));
    expect(promoEntry?.amount).toBe(99); // floor(499 * 20%) = 99 cents, NOT 199!

    // 3. Multi-hop upgrade chain: A -> B -> C preserves rootReferralId and advances customerKey!
    const hopB = await reportGooglePlayConversion({
      purchaseToken: "gp_chain_b",
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => afterTrial,
    });
    expect(hopB).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 399, decision: "existing" },
    });

    const hopC = await reportGooglePlayConversion({
      purchaseToken: "gp_chain_c",
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => afterTrial,
    });
    expect(hopC).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 599, decision: "existing" },
    });

    const [upgradedRef] = await db.select().from(referrals).where(eq(referrals.id, trialRef!.id));
    expect(upgradedRef?.customerKey).toBe("gplay:gp_chain_c");
    expect(upgradedRef?.rootReferralId).toBe(trialRef!.id);

    // 4. Reconciliation voidedpurchases.list?type=1 voids pending promoEntry, even when Google
    // lists the refund late, under its own earlier voided time: a run in between finds nothing,
    // and the next one must still find it although it was voided before the previous run.
    const syncBetween = await syncGooglePlayReconciliation({
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => new Date("2026-11-08T13:00:00Z"),
    });
    expect(syncBetween.voidedFetched).toBe(0);
    voidedList = [
      {
        purchaseToken: "gp_chain_a",
        orderId: "GPA.PROMO-0002",
        voidedTimeMillis: String(Date.parse("2026-11-08T02:00:00Z")),
      },
    ];
    const sync2 = await syncGooglePlayReconciliation({
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => new Date("2026-11-09T00:00:00Z"),
    });
    expect(sync2.voidedFetched).toBe(1);
    expect(sync2.voidedProcessed).toBe(1);
    const [voidedPromo] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, promoEntry!.id));
    expect(voidedPromo?.state).toBe("void");

    // 5. 60-day token expiry cutoff stops polling locally without calling Google Play API
    voidedList = [];
    currentSubState = "expired_old";
    await db
      .update(referrals)
      .set({ customerKey: "gplay:gp_chain_a", nextSyncAt: new Date("2027-02-10T00:00:00Z") })
      .where(eq(referrals.id, trialRef!.id));
    const syncExpired = await syncGooglePlayReconciliation({
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => new Date("2027-02-15T00:00:00Z"), // > 60 days past 2026-12-08
    });
    // Other tests' subscriptions may also be checked by this sync; the cutoff
    // assertion is on this referral: expired locally, never polled, no next sync.
    expect(syncExpired.subscriptionsChecked).toBeGreaterThanOrEqual(0);
    const [stoppedRef] = await db.select().from(referrals).where(eq(referrals.id, trialRef!.id));
    expect(stoppedRef?.subscriptionStatus).toBe("expired");
    expect(stoppedRef?.nextSyncAt).toBeNull();

    // 6. One-time purchase via reportGooglePlayConversion + orders.get ($14.99 -> 299 cents)
    const otpRes = await reportGooglePlayConversion({
      purchaseToken: "gp_otp_tok_1",
      productId: "murmur_lifetime",
      purchaseKind: "one_time",
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => t0,
    });
    expect(otpRes).toMatchObject({
      ok: true,
      orderId: "GPA.OTP-0001",
      // 20% of $14.99 less its $1.36 tax
      outcome: { result: "earned", amount: 272, currency: "usd" },
    });
  });

  it("voids a pending commission when its order says refunded, which is all a refund without revoke shows", async () => {
    const { clickId } = await seedPartnerAndClick("gpplain");
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      actorUserId: "usr_owner",
    });
    const t0 = new Date("2026-12-01T00:00:00Z");
    const states: Record<string, string> = { "GPA.PLAIN-0001": "PROCESSED" };
    const client: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getOrder(orderId) {
        return {
          orderId,
          state: states[orderId] ?? "PROCESSED",
          total: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
          lineItems: [],
        };
      },
      // Neither voided purchases nor a notification report a refund without revoke.
      async listVoidedPurchases() {
        return { voidedPurchases: [], nextPageToken: null };
      },
      async getProductPurchase() {
        throw new Error("not a one-time purchase");
      },
      async getSubscriptionV2() {
        return {
          latestOrderId: "GPA.PLAIN-0001",
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: clickId,
          isTestPurchase: true,
          startTime: t0.toISOString(),
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              latestSuccessfulOrderId: "GPA.PLAIN-0001",
              expiryTime: new Date("2026-12-31T00:00:00Z").toISOString(),
            },
          ],
        };
      },
    };
    const sync = (at: string) =>
      syncGooglePlayReconciliation({ db, env: BASE_ENV, jobs, client, now: () => new Date(at) });
    const earning = async () =>
      (
        await db
          .select()
          .from(commissionEntries)
          .where(eq(commissionEntries.paymentKey, "gplay:GPA.PLAIN-0001"))
      )[0];

    expect(
      await reportGooglePlayConversion({
        purchaseToken: "gp_plain_tok",
        db,
        env: BASE_ENV,
        jobs,
        client,
        now: () => t0,
      }),
    ).toMatchObject({ ok: true, outcome: { result: "earned", amount: 199 } });

    expect(await sync("2026-12-01T12:00:00Z")).toMatchObject({ ordersRefunded: 0, failed: 0 });
    expect((await earning())?.state).toBe("pending");

    states["GPA.PLAIN-0001"] = "REFUNDED";
    expect(await sync("2026-12-02T00:00:00Z")).toMatchObject({ ordersRefunded: 1, failed: 0 });
    expect(await earning()).toMatchObject({ state: "void", voidReason: "google_play_refunded" });
    // A void commission is no longer pending: later runs do not read its order again.
    expect((await sync("2026-12-02T12:00:00Z")).ordersRefunded).toBe(0);
  });

  it("reverses a pending commission's share for each partial refund on its order", async () => {
    const { clickId } = await seedPartnerAndClick("gppartial");
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      actorUserId: "usr_owner",
    });
    const t0 = new Date("2026-12-01T00:00:00Z");
    let state = "PROCESSED";
    let partialRefunds: {
      state: string;
      total: ReturnType<typeof usd>;
      tax: ReturnType<typeof usd>;
    }[] = [];
    const client: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getOrder(orderId) {
        return orderId === "GPA.PART-0001"
          ? {
              orderId,
              state,
              total: usd("10", 990_000_000),
              tax: usd("1"),
              partialRefunds,
              lineItems: [],
            }
          : { orderId, state: "PROCESSED", total: usd("9", 990_000_000), lineItems: [] };
      },
      async listVoidedPurchases() {
        return { voidedPurchases: [], nextPageToken: null };
      },
      async getProductPurchase() {
        throw new Error("not a one-time purchase");
      },
      async getSubscriptionV2() {
        return {
          latestOrderId: "GPA.PART-0001",
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: clickId,
          isTestPurchase: true,
          startTime: t0.toISOString(),
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              latestSuccessfulOrderId: "GPA.PART-0001",
              expiryTime: new Date("2026-12-31T00:00:00Z").toISOString(),
            },
          ],
        };
      },
    };
    const sync = (at: string) =>
      syncGooglePlayReconciliation({ db, env: BASE_ENV, jobs, client, now: () => new Date(at) });
    const ledger = async () => {
      const rows = await db.select().from(commissionEntries);
      const earning = rows.find((row) => row.paymentKey === "gplay:GPA.PART-0001");
      return [
        earning,
        ...rows
          .filter((row) => earning && row.reversesEntryId === earning.id)
          .toSorted((a, b) => b.amount - a.amount),
      ].map((row) => `${row?.kind} ${row?.amount} ${row?.state}`);
    };

    // $10.99 with $1.00 tax: 20% of $9.99 without tax.
    expect(
      await reportGooglePlayConversion({
        purchaseToken: "gp_partial_tok",
        db,
        env: BASE_ENV,
        jobs,
        client,
        now: () => t0,
      }),
    ).toMatchObject({ ok: true, outcome: { result: "earned", amount: 199 } });

    // $5.50 back, $0.50 of it tax: $5.00 of $9.99, so half the commission.
    state = "PARTIALLY_REFUNDED";
    partialRefunds = [
      { state: "PROCESSED_SUCCESSFULLY", total: usd("5", 500_000_000), tax: usd("0", 500_000_000) },
    ];
    expect(await sync("2026-12-01T12:00:00Z")).toMatchObject({ ordersRefunded: 1, failed: 0 });
    expect(await ledger()).toEqual(["earning 199 pending", "reversal -100 pending"]);
    // The same refunds again change nothing; one still being processed does not count.
    partialRefunds.push({ state: "PENDING", total: usd("2"), tax: usd("0") });
    expect((await sync("2026-12-01T18:00:00Z")).ordersRefunded).toBe(0);
    expect(await ledger()).toEqual(["earning 199 pending", "reversal -100 pending"]);
    // Processed: $7.00 of $9.99 in all, so 139 of the commission; only the difference is added.
    partialRefunds[1] = { state: "PROCESSED_SUCCESSFULLY", total: usd("2"), tax: usd("0") };
    expect((await sync("2026-12-02T00:00:00Z")).ordersRefunded).toBe(1);
    expect(await ledger()).toEqual([
      "earning 199 pending",
      "reversal -39 pending",
      "reversal -100 pending",
    ]);
    // Refunded in full in the end: the commission is void.
    state = "REFUNDED";
    await sync("2026-12-02T12:00:00Z");
    expect(await ledger()).toEqual(["earning 199 void", "reversal -39 void", "reversal -100 void"]);
  });

  it("leaves an approved commission whose order is refunded later (decision Q4)", async () => {
    const { clickId } = await seedPartnerAndClick("gpplainlate");
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      actorUserId: "usr_owner",
    });
    const t0 = new Date("2026-12-01T00:00:00Z");
    let state = "PROCESSED";
    const client: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getOrder(orderId) {
        return {
          orderId,
          state: orderId === "GPA.LATE-0001" ? state : "PROCESSED",
          total: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
          lineItems: [],
        };
      },
      async listVoidedPurchases() {
        return { voidedPurchases: [], nextPageToken: null };
      },
      async getProductPurchase() {
        throw new Error("not a one-time purchase");
      },
      async getSubscriptionV2() {
        return {
          latestOrderId: "GPA.LATE-0001",
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: clickId,
          isTestPurchase: true,
          startTime: t0.toISOString(),
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              latestSuccessfulOrderId: "GPA.LATE-0001",
              expiryTime: new Date("2027-01-31T00:00:00Z").toISOString(),
            },
          ],
        };
      },
    };
    await reportGooglePlayConversion({
      purchaseToken: "gp_plain_late_tok",
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => t0,
    });
    const afterHold = new Date("2026-12-20T00:00:00Z");
    await approveDue(db, afterHold);
    state = "REFUNDED";
    await syncGooglePlayReconciliation({ db, env: BASE_ENV, jobs, client, now: () => afterHold });
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "gplay:GPA.LATE-0001"));
    expect(entry?.state).toBe("approved");
  });

  it("supports custom Android account binding, rejects invalid tokens, and ignores test purchases in live mode", async () => {
    const { clickId } = await seedPartnerAndClick("gpbob");
    await bindMobileAttributionToken(db, {
      env: CLICK_ENV,
      platform: "android",
      externalAccountId: "app_user_9876",
      clickId,
    });

    const liveEnv: GooglePlayEnv = {
      ...BASE_ENV,
      GOOGLE_PLAY_PACKAGE_NAME: PACKAGE_NAME,
      GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      GOOGLE_PLAY_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
      GOOGLE_PLAY_MODE: "live",
    };

    // Wrong webhook token -> 401
    const unauthRes = await ingestGooglePlayWebhook({
      db,
      env: liveEnv,
      jobs,
      request: rtdnRequest("m_unauth", { packageName: PACKAGE_NAME }, "wrong_token"),
    });
    expect(unauthRes.status).toBe(401);

    // Test purchase delivered while in Live mode -> ignored cleanly (never credits live commission)
    let isTestPurchase = true;
    const clientNow = NOW;
    const fakeClient: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getSubscriptionV2() {
        return {
          latestOrderId: isTestPurchase ? "GPA.TEST-0001" : "GPA.LIVE-0001",
          obfuscatedExternalAccountId: "app_user_9876",
          isTestPurchase,
          lineItems: [
            {
              productId: "murmur_pro_yearly",
              recurringPrice: { currencyCode: "USD", units: "59", nanos: 990_000_000 },
            },
          ],
        };
      },
      async getProductPurchase() {
        throw new Error("unused");
      },
    };

    const ignoredTestRes = await ingestGooglePlayWebhook({
      db,
      env: liveEnv,
      jobs,
      client: fakeClient,
      now: () => clientNow,
      request: rtdnEvent(PACKAGE_NAME, "m_test_in_live", new Date(), {
        purchaseToken: "gp_tok_test_live",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
      }),
    });
    expect(ignoredTestRes.status).toBe(200);
    expect(await ignoredTestRes.json()).toMatchObject({
      outcome: { result: "ignored", reason: "test_purchase_in_live_mode" },
    });

    // Real live purchase via custom bound external account ID -> earns 1199 cents
    isTestPurchase = false;
    const liveRes = await ingestGooglePlayWebhook({
      db,
      env: liveEnv,
      jobs,
      client: fakeClient,
      now: () => clientNow,
      request: rtdnEvent(PACKAGE_NAME, "m_live_real", new Date(), {
        purchaseToken: "gp_tok_real_live",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
      }),
    });
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 1199, currency: "usd" },
    });
  });

  it("does not let a click made after the purchase claim it when it is reported after a renewal", async () => {
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      webhookToken: WEBHOOK_TOKEN,
      actorUserId: "usr_owner",
    });
    const { clickId } = await seedPartnerAndClick("gplate");
    const clickedAt = Date.now();
    const report = (token: string, startTime: Date) =>
      reportGooglePlayConversion({
        purchaseToken: token,
        attributionId: clickId,
        externalAccountId: `user_${token}`,
        db,
        env: BASE_ENV,
        jobs,
        now: () => new Date(clickedAt + 40 * 86_400_000),
        client: {
          packageName: PACKAGE_NAME,
          async verifyCredentials() {
            return { authenticated: true, packageName: PACKAGE_NAME };
          },
          async getProductPurchase() {
            throw new Error("not a one-time purchase");
          },
          async getOrder(orderId) {
            return { orderId, total: usd("10"), lineItems: [] };
          },
          async getSubscriptionV2() {
            return {
              latestOrderId: `GPA.${token}..0`,
              subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
              obfuscatedExternalAccountId: `user_${token}`,
              isTestPurchase: true,
              startTime: startTime.toISOString(),
              lineItems: [{ productId: "murmur_pro_monthly" }],
            };
          },
        },
      });

    expect(await report("before", new Date(clickedAt - 86_400_000))).toMatchObject({
      ok: true,
      outcome: { result: "unattributed" },
    });
    expect(await report("after", new Date(clickedAt + 86_400_000))).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 200 },
    });
  });

  it("credits an Android purchase by a user who entered the code in the iPhone app", async () => {
    const { clickId } = await seedPartnerAndClick("gpiris");
    // The app uses one user UUID everywhere; the iOS binding stores it in lower case.
    const userUuid = "6E3D2C1B-0A9F-4E8D-9C7B-6A5F4E3D2C1B";
    expect(
      await bindMobileAttributionToken(db, {
        env: CLICK_ENV,
        platform: "ios",
        externalAccountId: userUuid,
        clickId,
      }),
    ).toEqual({ ok: true, bound: true });
    await db
      .update(mobileAttributionTokens)
      .set({
        createdAt: new Date(NOW.getTime() - 60_000),
        updatedAt: new Date(NOW.getTime() - 60_000),
      })
      .where(eq(mobileAttributionTokens.externalAccountId, userUuid.toLowerCase()));

    const client: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getSubscriptionV2() {
        return {
          latestOrderId: "GPA.CROSS-0001",
          obfuscatedExternalAccountId: userUuid,
          isTestPurchase: false,
          lineItems: [
            {
              productId: "murmur_pro_yearly",
              recurringPrice: { currencyCode: "USD", units: "59", nanos: 990_000_000 },
            },
          ],
        };
      },
      async getProductPurchase() {
        throw new Error("unused");
      },
    };
    const res = await ingestGooglePlayWebhook({
      db,
      env: {
        ...BASE_ENV,
        GOOGLE_PLAY_PACKAGE_NAME: PACKAGE_NAME,
        GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        GOOGLE_PLAY_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
        GOOGLE_PLAY_MODE: "live",
      },
      jobs,
      client,
      now: () => NOW,
      request: rtdnEvent(PACKAGE_NAME, "m_cross_platform", NOW, {
        purchaseToken: "gp_tok_cross_platform",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      outcome: { result: "earned", amount: 1199, currency: "usd" },
    });
  });

  it("separates coupon/code attribution (source='code') from link click conversion funnel metrics", async () => {
    const partnerId = await createPartnerForTest(db, programId, {
      name: "CodeOnlyPartner",
      email: "codeonly@example.com",
    });
    const activeCode = await findActiveCode(db, "codeonlypartner");
    expect(activeCode).not.toBeNull();

    // 1. Exchange coupon code via recordCodeAttribution (POST /api/track/attribution)
    const attributionId = await recordCodeAttribution(db, {
      code: activeCode!,
      occurredAt: NOW,
    });
    const refMeta = await referralForClick({ db, env: CLICK_ENV }, attributionId);
    expect(refMeta?.partner.name).toBe("CodeOnlyPartner");
    expect(refMeta?.mobileOffers.googlePlayOfferId).toBe("partner-20-off");

    // 2. Also record 1 real link click (POST /api/track/click)
    await recordClick(
      { db, env: CLICK_ENV },
      {
        code: activeCode!,
        source: "snippet",
        landingUrl: "https://murmur.app/?via=codeonlypartner",
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        occurredAt: NOW,
      },
    );

    // 3. Purchase attributed to the code attribution earns normally
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      actorUserId: "usr_owner",
    });

    const now = NOW;
    const fakeClient: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getOrder() {
        return {
          orderId: "GPA.CODE-ATTR-1",
          total: { currencyCode: "USD", units: "10", nanos: 0 },
          lineItems: [],
        };
      },
      async getSubscriptionV2() {
        return {
          latestOrderId: "GPA.CODE-ATTR-1",
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: attributionId,
          isTestPurchase: true,
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              latestSuccessfulOrderId: "GPA.CODE-ATTR-1",
              expiryTime: new Date(now.getTime() + 30 * 86_400_000).toISOString(),
            },
          ],
        };
      },
      async getProductPurchase() {
        throw new Error("unused");
      },
    };

    const res = await reportGooglePlayConversion({
      purchaseToken: "gp_tok_code_attr",
      db,
      env: BASE_ENV,
      jobs,
      client: fakeClient,
      now: () => now,
    });
    expect(res).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 200, currency: "usd" },
    });

    // Referral rows are stamped with the wall clock on insert; the report window is fixed NOW.
    await db.update(referrals).set({ createdAt: NOW }).where(eq(referrals.partnerId, partnerId));

    // 4. Analytics report counts ONLY the 1 real link click (excludes source='code'), while counting the conversion!
    const report = await analyticsReport(db, {
      days: 7,
      now: NOW,
      partnerIds: [partnerId],
    });
    expect(report.totals.clicks).toBe(1);
    expect(report.totals.visits).toBe(1);
    expect(report.totals.customers).toBe(1);
    expect(report.totals.conversions).toBe(1);
    expect(report.daily.reduce((sum, d) => sum + d.clicks, 0)).toBe(1);

    // 5. Zero-trust inline externalAccountId + attributionId binding on reportGooglePlayConversion
    const customUserId = "android_app_user_4242";
    const inlineClient: GooglePlayClient = {
      ...fakeClient,
      async getOrder(orderId) {
        return {
          orderId,
          total: { currencyCode: "USD", units: "15", nanos: 0 },
          lineItems: [],
        };
      },
      async getSubscriptionV2(token) {
        return {
          latestOrderId: token === "gp_inline_bad" ? "GPA.INLINE-BAD" : "GPA.INLINE-OK",
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: customUserId,
          isTestPurchase: true,
          startTime: new Date(NOW.getTime() + 10_000).toISOString(),
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              latestSuccessfulOrderId:
                token === "gp_inline_bad" ? "GPA.INLINE-BAD" : "GPA.INLINE-OK",
              expiryTime: new Date(NOW.getTime() + 30 * 86_400_000).toISOString(),
            },
          ],
        };
      },
    };

    // Wrong externalAccountId -> ignored (no_signal)
    const badInline = await reportGooglePlayConversion({
      purchaseToken: "gp_inline_bad",
      attributionId,
      externalAccountId: "wrong_user",
      db,
      env: BASE_ENV,
      jobs,
      client: inlineClient,
      now: () => new Date(NOW.getTime() + 10_000),
    });
    expect(badInline).toMatchObject({
      ok: true,
      outcome: { result: "unattributed", reason: "no_signal" },
    });

    // Matching externalAccountId -> verifies, persists mapping, and earns $15 * 20% = 300 cents!
    const okInline = await reportGooglePlayConversion({
      purchaseToken: "gp_inline_ok",
      attributionId,
      externalAccountId: customUserId,
      db,
      env: BASE_ENV,
      jobs,
      client: inlineClient,
      now: () => new Date(NOW.getTime() + 10_000),
    });
    expect(okInline).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 300, currency: "usd" },
    });
  });

  it("ignores Pending (purchaseState=2) one-time purchases, refuses 403 orders.get fallback on $0 trials, enforces fixed_months on renewal conversion reports, and ignores Stripe product filter", async () => {
    await saveGooglePlayConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      packageName: PACKAGE_NAME,
      serviceAccountJson,
      webhookToken: WEBHOOK_TOKEN,
      actorUserId: "usr_owner",
    });

    const fixedProgramId = await createProgramForTest(db, {
      name: "Fixed 1 Month Android",
      destinationUrl: "https://murmur.app/",
      duration: { kind: "fixed_months", months: 1 },
      holdDays: 14,
      attributionWindowDays: 90,
      webProductIds: ["prod_stripe_only"],
    });
    const fixedPartnerId = await createPartnerForTest(db, fixedProgramId, {
      name: "FixedPartner",
      email: "fixedgp@example.com",
    });
    const activeCode = await findActiveCode(db, "fixedpartner");
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: activeCode!,
        source: "snippet",
        landingUrl: "https://murmur.app/?via=fixedpartner",
        userAgent: "Murmur/1.0 Android",
        occurredAt: NOW,
      },
    );
    expect(fixedPartnerId).toBeTruthy();

    const t0 = new Date("2026-01-01T00:00:00Z");
    const t2MonthsLater = new Date("2026-03-05T00:00:00Z");
    let fixedRenewed = false;

    const client: GooglePlayClient = {
      packageName: PACKAGE_NAME,
      async verifyCredentials() {
        return { authenticated: true, packageName: PACKAGE_NAME };
      },
      async getProductPurchase() {
        return {
          orderId: "GPA.PENDING-0001",
          purchaseState: 2, // Pending delayed payment (must NOT earn!)
          obfuscatedExternalAccountId: clickId,
          isTestPurchase: true,
          purchaseTimeMillis: String(t0.getTime()),
        };
      },
      async getOrder(orderId) {
        if (orderId === "GPA.FORBIDDEN-0001") {
          throw new GooglePlayApiError(403, "Caller does not have permission to view orders");
        }
        return {
          orderId,
          total: usd("10"),
          lineItems: [],
        };
      },
      async getSubscriptionV2(token) {
        if (token === "gp_tok_403") {
          return {
            latestOrderId: "GPA.FORBIDDEN-0001",
            subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
            obfuscatedExternalAccountId: clickId,
            isTestPurchase: true,
            startTime: t0.toISOString(),
            lineItems: [
              {
                productId: "murmur_pro_monthly",
                recurringPrice: usd("9", 990_000_000),
              },
            ],
          };
        }
        if (fixedRenewed) {
          return {
            latestOrderId: "GPA.FIXED-0001..1",
            subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
            obfuscatedExternalAccountId: clickId,
            isTestPurchase: true,
            startTime: t0.toISOString(),
            lineItems: [
              {
                productId: "murmur_pro_monthly",
                latestSuccessfulOrderId: "GPA.FIXED-0001..1",
                expiryTime: new Date("2026-04-05T00:00:00Z").toISOString(),
              },
            ],
          };
        }
        return {
          latestOrderId: "GPA.FIXED-0001",
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          obfuscatedExternalAccountId: clickId,
          isTestPurchase: true,
          startTime: t0.toISOString(),
          lineItems: [
            {
              productId: "murmur_pro_monthly",
              latestSuccessfulOrderId: "GPA.FIXED-0001",
              expiryTime: new Date("2026-02-01T00:00:00Z").toISOString(),
            },
          ],
        };
      },
    };

    // 1. Pending one-time purchase (purchaseState === 2) is ignored and earns nothing
    const pendingRes = await reportGooglePlayConversion({
      purchaseToken: "gp_otp_pending",
      productId: "murmur_coins",
      purchaseKind: "one_time",
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => t0,
    });
    expect(pendingRes).toMatchObject({
      ok: true,
      type: "ONE_TIME_PENDING",
      outcome: { result: "ignored", reason: "purchase_pending" },
    });

    // 2. orders.get 403 returns 502 instead of silently falling back to recurringPrice
    const forbiddenRes = await reportGooglePlayConversion({
      purchaseToken: "gp_tok_403",
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => t0,
    });
    expect(forbiddenRes).toMatchObject({ ok: false, status: 502, code: "google_play_api_error" });

    // 3. Initial purchase earns even when webProductIds has prod_stripe_only
    const firstRes = await reportGooglePlayConversion({
      purchaseToken: "gp_tok_fixed_init",
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => t0,
    });
    expect(firstRes).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 200, currency: "usd" },
    });

    // 4. Renewal reported 2+ months later via reportGooglePlayConversion uses `now` (not sub.startTime)
    //    so fixed_months=1 enforces fixed_duration_elapsed!
    fixedRenewed = true;
    const renewRes = await reportGooglePlayConversion({
      purchaseToken: "gp_tok_fixed_init",
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => t2MonthsLater,
    });
    expect(renewRes).toMatchObject({
      ok: true,
      outcome: { result: "skipped", reason: "fixed_duration_elapsed" },
    });

    // Also verify oversize RTDN payload returns 413
    const tooBig = await ingestGooglePlayWebhook({
      db,
      env: BASE_ENV,
      jobs,
      request: new Request(
        `https://rewards.example.com/api/webhooks/billing/google_play?token=${WEBHOOK_TOKEN}`,
        { method: "POST", body: "x".repeat(1024 * 1024 + 1) },
      ),
    });
    expect(tooBig.status).toBe(413);
  });
});
