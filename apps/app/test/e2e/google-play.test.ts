import { generateKeyPairSync } from "node:crypto";
import {
  GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION,
  type GooglePlayClient,
} from "@betterrewards/google-play";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  disconnectGooglePlayConfig,
  type GooglePlayEnv,
  readGooglePlayConfig,
  saveGooglePlayConfig,
} from "~/server/billing/google-play-config";
import { ingestGooglePlayWebhook } from "~/server/billing/google-play-process";
import {
  bindMobileAttributionToken,
  listBillingProviderEvents,
} from "~/server/billing/apple-process";
import type { Database } from "~/server/db/index";
import {
  billingProviderConfigs,
  billingProviderEvents,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDue } from "~/server/services/ledger";
import { createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const AUTH_SECRET = "g".repeat(32);
const PACKAGE_NAME = "com.hardhackerlabs.murmur";
const WEBHOOK_TOKEN = "gplay_secret_token_123";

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
    `https://rewards.example.com/api/webhooks/google-play?token=${encodeURIComponent(token)}`,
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

describe.skipIf(!hasTestDatabase)("Google Play Billing end-to-end", () => {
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
    programId = await createProgram(
      db,
      null,
      {
        name: "Murmur Pro Android",
        destinationUrl: "https://murmur.app/",
        rate: { type: "percent", bps: 2000 }, // 20%
        duration: { kind: "lifetime" },
        holdDays: 14,
        attributionWindowDays: 90,
        discount: null,
        googlePlayOfferId: "partner-20-off",
        eligibleStripeProductIds: [],
      },
      "usr_owner",
    );
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    await db.delete(billingProviderEvents);
    await db.delete(billingProviderConfigs);
    await db.delete(mobileAttributionTokens);
    sentJobs.length = 0;
  });

  async function seedPartnerAndClick(code: string) {
    const partnerId = await createPartner(
      db,
      null,
      {
        programId,
        name: code,
        email: `${code}@example.com`,
        externalId: null,
        approve: true,
      },
      "usr_owner",
    );
    const activeCode = await findActiveCode(db, code);
    expect(activeCode).not.toBeNull();
    const clickId = await recordClick(db, {
      code: activeCode!,
      source: "snippet",
      landingUrl: `https://murmur.app/?via=${code}`,
      userAgent: "Murmur/1.0 Android",
      ip: "203.0.113.20",
      authSecret: AUTH_SECRET,
    });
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

    const now = new Date();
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
      request: rtdnRequest("m_2", {
        packageName: PACKAGE_NAME,
        eventTimeMillis: String(now.getTime()),
        subscriptionNotification: {
          notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
          purchaseToken: "gp_tok_1",
          subscriptionId: "murmur_pro_monthly",
        },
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
    expect(items[0]?.stripeProductId).toBe("murmur_pro_monthly");

    // 3. RENEWED on upgraded token (linkedPurchaseToken resolves existing referral!)
    currentOrder = "GPA.1111-2222-3333-44444..0";
    const renewRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnRequest("m_3", {
        packageName: PACKAGE_NAME,
        eventTimeMillis: String(now.getTime() + 60_000),
        subscriptionNotification: {
          notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RENEWED,
          purchaseToken: "gp_tok_upgraded",
          subscriptionId: "murmur_pro_monthly",
        },
      }),
    });
    expect(renewRes.status).toBe(200);
    expect(await renewRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 199, decision: "existing" },
    });

    // 4. VOIDED_PURCHASE on pending order 1 voids the pending earning
    const voidRes = await ingestGooglePlayWebhook({
      ...opts,
      request: rtdnRequest("m_4", {
        packageName: PACKAGE_NAME,
        voidedPurchaseNotification: {
          purchaseToken: "gp_tok_1",
          orderId: "GPA.1111-2222-3333-44444",
        },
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

    // 5. After hold period approval, REVOKED respects Q4 (frozen_after_approval)
    const afterHold = new Date(now.getTime() + 15 * 86_400_000);
    await approveDue(db, afterHold);
    const revokeRes = await ingestGooglePlayWebhook({
      ...opts,
      now: () => afterHold,
      request: rtdnRequest("m_5", {
        packageName: PACKAGE_NAME,
        subscriptionNotification: {
          notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.REVOKED,
          purchaseToken: "gp_tok_upgraded",
        },
      }),
    });
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toMatchObject({
      outcome: { result: "skipped", reason: "frozen_after_approval" },
    });

    // 6. EXPIRED marks referral ended
    const expRes = await ingestGooglePlayWebhook({
      ...opts,
      now: () => afterHold,
      request: rtdnRequest("m_6", {
        packageName: PACKAGE_NAME,
        subscriptionNotification: {
          notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.EXPIRED,
          purchaseToken: "gp_tok_upgraded",
        },
      }),
    });
    expect(expRes.status).toBe(200);
    expect(await expRes.json()).toMatchObject({ outcome: { result: "subscription_ended" } });

    const [refRow] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.stripeCustomerId, "gplay:gp_tok_1"));
    expect(refRow?.subscriptionStatus).toBe("expired");
    expect(await listBillingProviderEvents(db, "google_play")).toHaveLength(6);

    await disconnectGooglePlayConfig(db, BASE_ENV, "usr_owner");
    expect((await readGooglePlayConfig(db, BASE_ENV)).enabled).toBe(false);
  });

  it("supports custom Android account binding, rejects invalid tokens, and ignores test purchases in live mode", async () => {
    const { clickId } = await seedPartnerAndClick("gpbob");
    await bindMobileAttributionToken(db, {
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
      request: rtdnRequest("m_test_in_live", {
        packageName: PACKAGE_NAME,
        subscriptionNotification: {
          notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
          purchaseToken: "gp_tok_test_live",
        },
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
      request: rtdnRequest("m_live_real", {
        packageName: PACKAGE_NAME,
        subscriptionNotification: {
          notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
          purchaseToken: "gp_tok_real_live",
        },
      }),
    });
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 1199, currency: "usd" },
    });
  });
});
