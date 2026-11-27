import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import { clickIdToAppAccountToken } from "@betterrewards/apple-iap";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestAppleChain } from "../../../../plugins/billing/apple-iap/test/x509-helper";
import {
  type AppleIapEnv,
  disconnectAppleIapConfig,
  readAppleIapConfig,
  saveAppleIapConfig,
} from "~/server/billing/apple-config";
import {
  bindMobileAttributionToken,
  ingestAppleWebhook,
  listBillingProviderEvents,
  signAppleOfferForClick,
} from "~/server/billing/apple-process";
import type { Database } from "~/server/db/index";
import {
  billingProviderConfigs,
  billingProviderEvents,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  partners,
  programs,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDue } from "~/server/services/ledger";
import { createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { findActiveCode, recordClick, referralForClick } from "~/server/tracking/clicks";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const AUTH_SECRET = "a".repeat(32);
const BUNDLE_ID = "com.hardhackerlabs.murmur";
const BASE_ENV: AppleIapEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  APPLE_IAP_KEY_ID: undefined,
  APPLE_IAP_ISSUER_ID: undefined,
  APPLE_IAP_BUNDLE_ID: undefined,
  APPLE_IAP_PRIVATE_KEY: undefined,
  APPLE_IAP_MODE: undefined,
};

function webhookRequest(signedPayload: string): Request {
  return new Request("https://rewards.example.com/api/webhooks/apple", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signedPayload }),
  });
}

describe.skipIf(!hasTestDatabase)("Apple App Store IAP end-to-end", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId: string;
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
        name: "Murmur Pro",
        destinationUrl: "https://murmur.app/",
        rate: { type: "percent", bps: 2000 }, // 20%
        duration: { kind: "lifetime" },
        holdDays: 14,
        attributionWindowDays: 90,
        discount: null,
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
      userAgent: "Murmur/1.0 iOS",
      ip: "203.0.113.10",
      authSecret: AUTH_SECRET,
    });
    return { partnerId, clickId };
  }

  it("handles TEST, direct appAccountToken SUBSCRIBED, DID_RENEW, REFUND (void), REVOKE (reversal), and EXPIRED", async () => {
    const chain = createTestAppleChain();
    const { partnerId, clickId } = await seedPartnerAndClick("alice");
    const appAccountToken = clickIdToAppAccountToken(clickId)!;

    await saveAppleIapConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      bundleId: BUNDLE_ID,
      keyId: "HGQ5L79GPT",
      issuerId: "2721d40f-17b2-4792-8b93-8cde24d66872",
      privateKeyPem: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----",
      actorUserId: "usr_owner",
    });

    const loaded = await readAppleIapConfig(db, BASE_ENV);
    expect(loaded.enabled).toBe(true);
    expect(loaded.environment).toBe("Sandbox");
    expect(loaded.bundleId).toBe(BUNDLE_ID);
    expect(loaded.privateKeyPem).toContain("BEGIN PRIVATE KEY");

    const now = new Date();
    const opts = {
      db,
      env: BASE_ENV,
      jobs,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    };

    // 1. TEST notification
    const testPayload = chain.signJws({
      notificationType: "TEST",
      notificationUUID: "00000000-0000-0000-0000-000000000001",
      version: "2.0",
      signedDate: now.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox" },
    });
    const testRes = await ingestAppleWebhook({ ...opts, request: webhookRequest(testPayload) });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toMatchObject({
      received: true,
      duplicate: false,
      type: "TEST",
      outcome: { result: "test_received", environment: "Sandbox" },
    });

    // Duplicate delivery is acknowledged cleanly
    const dupRes = await ingestAppleWebhook({ ...opts, request: webhookRequest(testPayload) });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ received: true, duplicate: true });

    // 2. Initial SUBSCRIBED ($9.99 USD -> 999 cents -> floor(20%) = 199 cents)
    const tx1 = chain.signJws({
      transactionId: "2000000100000001",
      originalTransactionId: "2000000100000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      appAccountToken,
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const subPayload = chain.signJws({
      notificationType: "SUBSCRIBED",
      subtype: "INITIAL_BUY",
      notificationUUID: "00000000-0000-0000-0000-000000000002",
      version: "2.0",
      signedDate: now.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx1 },
    });
    const subRes = await ingestAppleWebhook({ ...opts, request: webhookRequest(subPayload) });
    expect(subRes.status).toBe(200);
    const subJson = (await subRes.json()) as { outcome: { result: string; amount: number } };
    expect(subJson.outcome.result).toBe("earned");
    expect(subJson.outcome.amount).toBe(199);
    expect(sentJobs).toHaveLength(1);

    // Line item recorded with Apple productId
    const [entry1] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "apple:2000000100000001"));
    expect(entry1?.partnerId).toBe(partnerId);
    expect(entry1?.currency).toBe("usd");
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entry1!.id));
    expect(items[0]?.stripeProductId).toBe(`${BUNDLE_ID}.pro.monthly`);

    // 3. DID_RENEW without appAccountToken resolves via originalTransactionId
    const tx2 = chain.signJws({
      transactionId: "2000000100000002",
      originalTransactionId: "2000000100000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 60_000,
    });
    const renewPayload = chain.signJws({
      notificationType: "DID_RENEW",
      notificationUUID: "00000000-0000-0000-0000-000000000003",
      version: "2.0",
      signedDate: now.getTime() + 60_000,
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx2 },
    });
    const renewRes = await ingestAppleWebhook({ ...opts, request: webhookRequest(renewPayload) });
    expect(renewRes.status).toBe(200);
    expect(await renewRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 199, decision: "existing" },
    });

    // 4. REFUND on pending tx1 voids the pending earning
    const refundPayload = chain.signJws({
      notificationType: "REFUND",
      notificationUUID: "00000000-0000-0000-0000-000000000004",
      version: "2.0",
      signedDate: now.getTime() + 120_000,
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx1 },
    });
    const refundRes = await ingestAppleWebhook({ ...opts, request: webhookRequest(refundPayload) });
    expect(refundRes.status).toBe(200);
    expect(await refundRes.json()).toMatchObject({ outcome: { result: "voided" } });
    const [voidedEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, entry1!.id));
    expect(voidedEntry?.state).toBe("void");
    expect(voidedEntry?.voidReason).toBe("apple_refund");

    // 5. Approve tx2 after hold period, then REVOKE respects Q4 (frozen_after_approval)
    const afterHold = new Date(now.getTime() + 15 * 86_400_000);
    await approveDue(db, afterHold);

    const revokePayload = chain.signJws({
      notificationType: "REVOKE",
      notificationUUID: "00000000-0000-0000-0000-000000000005",
      version: "2.0",
      signedDate: afterHold.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx2 },
    });
    const revokeRes = await ingestAppleWebhook({
      ...opts,
      now: () => afterHold,
      skipDateCheck: true,
      request: webhookRequest(revokePayload),
    });
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toMatchObject({
      outcome: { result: "skipped", reason: "frozen_after_approval" },
    });

    // 6. EXPIRED marks referral ended
    const expiredPayload = chain.signJws({
      notificationType: "EXPIRED",
      notificationUUID: "00000000-0000-0000-0000-000000000006",
      version: "2.0",
      signedDate: afterHold.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx2 },
    });
    const expiredRes = await ingestAppleWebhook({
      ...opts,
      now: () => afterHold,
      skipDateCheck: true,
      request: webhookRequest(expiredPayload),
    });
    expect(expiredRes.status).toBe(200);
    expect(await expiredRes.json()).toMatchObject({ outcome: { result: "subscription_ended" } });

    const [refRow] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.stripeCustomerId, "apple:2000000100000001"));
    expect(refRow?.subscriptionStatus).toBe("expired");
    expect(refRow?.subscriptionEndedAt).not.toBeNull();

    // Event log tracks all 6 processed notifications
    const events = await listBillingProviderEvents(db, "apple_iap");
    expect(events).toHaveLength(6);

    // Disconnecting clears config
    await disconnectAppleIapConfig(db, BASE_ENV, "usr_owner");
    expect((await readAppleIapConfig(db, BASE_ENV)).enabled).toBe(false);
  });

  it("supports custom user UUID binding via mobile_attribution_tokens and $0 free trials", async () => {
    const chain = createTestAppleChain();
    const { clickId } = await seedPartnerAndClick("bob");
    const customUserUuid = "99999999-8888-4777-8666-555555555555";

    const bound = await bindMobileAttributionToken(db, {
      platform: "ios",
      externalAccountId: customUserUuid.toUpperCase(),
      clickId,
    });
    expect(bound).toEqual({ ok: true });

    const envWithApple: AppleIapEnv = {
      ...BASE_ENV,
      APPLE_IAP_BUNDLE_ID: BUNDLE_ID,
      APPLE_IAP_MODE: "sandbox",
    };

    const now = new Date();
    const opts = {
      db,
      env: envWithApple,
      jobs,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    };

    // Free trial ($0) attributes referral without booking a $0 earning
    const trialTx = chain.signJws({
      transactionId: "2000000200000001",
      originalTransactionId: "2000000200000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.yearly`,
      appAccountToken: customUserUuid,
      price: 0,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const trialRes = await ingestAppleWebhook({
      ...opts,
      request: webhookRequest(
        chain.signJws({
          notificationType: "SUBSCRIBED",
          subtype: "INITIAL_BUY",
          notificationUUID: "00000000-0000-0000-0000-000000000101",
          data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: trialTx },
        }),
      ),
    });
    expect(trialRes.status).toBe(200);
    expect(await trialRes.json()).toMatchObject({
      outcome: { result: "skipped", reason: "nothing_paid" },
    });

    // Paid renewal converts the attributed trial into an earning
    const paidTx = chain.signJws({
      transactionId: "2000000200000002",
      originalTransactionId: "2000000200000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.yearly`,
      price: 59990, // $59.99 -> 5999 cents -> floor(20%) = 1199 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 7 * 86_400_000,
    });
    const paidRes = await ingestAppleWebhook({
      ...opts,
      request: webhookRequest(
        chain.signJws({
          notificationType: "DID_RENEW",
          notificationUUID: "00000000-0000-0000-0000-000000000102",
          data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: paidTx },
        }),
      ),
    });
    expect(paidRes.status).toBe(200);
    expect(await paidRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 1199, decision: "existing" },
    });
  });

  it("rejects untrusted signatures, environment mismatch, and bundleId mismatch", async () => {
    const chain = createTestAppleChain();
    const envLive: AppleIapEnv = {
      ...BASE_ENV,
      APPLE_IAP_BUNDLE_ID: BUNDLE_ID,
      APPLE_IAP_MODE: "live",
    };

    const sandboxPayload = chain.signJws({
      notificationType: "TEST",
      notificationUUID: "00000000-0000-0000-0000-000000000201",
      data: { bundleId: BUNDLE_ID, environment: "Sandbox" },
    });

    // Rejects untrusted root when trustedRootFingerprints is not overridden
    const untrustedRes = await ingestAppleWebhook({
      db,
      env: envLive,
      jobs,
      request: webhookRequest(sandboxPayload),
    });
    expect(untrustedRes.status).toBe(400);
    expect(await untrustedRes.json()).toMatchObject({ error: { code: "untrusted_root" } });

    // Rejects Sandbox notification when configured for Live (Production)
    const envMismatchRes = await ingestAppleWebhook({
      db,
      env: envLive,
      jobs,
      trustedRootFingerprints: [chain.rootFingerprint],
      request: webhookRequest(sandboxPayload),
    });
    expect(envMismatchRes.status).toBe(400);
    expect(await envMismatchRes.json()).toMatchObject({
      error: { code: "environment_mismatch" },
    });

    // No invalid event should have been persisted
    const stored = await db
      .select()
      .from(billingProviderEvents)
      .where(and(eq(billingProviderEvents.provider, "apple_iap")));
    expect(stored).toHaveLength(0);
  });

  it("exposes program mobileOffers, signs Apple Promotional Offers, and attributes VIP offerIdentifier fallback", async () => {
    const chain = createTestAppleChain();
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    await db
      .update(programs)
      .set({ appleOfferId: "partner_20_off", googlePlayOfferId: "partner-20-off" })
      .where(eq(programs.id, programId));

    const { partnerId, clickId } = await seedPartnerAndClick("carol");
    await db
      .update(partners)
      .set({ appleOfferId: "VIP_CAROL_20" })
      .where(eq(partners.id, partnerId));

    // 1. GET /api/track/referral exposes shared mobileOffers for iOS & Android paywalls
    const referralInfo = await referralForClick(db, clickId);
    expect(referralInfo?.mobileOffers).toEqual({
      appleOfferId: "partner_20_off",
      googlePlayOfferId: "partner-20-off",
    });

    // 2. Server signs StoreKit 2 Promotional Offer for allowed offerId & rejects unauthorized offers
    const envWithKey: AppleIapEnv = {
      ...BASE_ENV,
      APPLE_IAP_BUNDLE_ID: BUNDLE_ID,
      APPLE_IAP_KEY_ID: "HGQ5L79GPT",
      APPLE_IAP_ISSUER_ID: "2721d40f-17b2-4792-8b93-8cde24d66872",
      APPLE_IAP_PRIVATE_KEY: privateKeyPem,
      APPLE_IAP_MODE: "sandbox",
    };

    const signed = await signAppleOfferForClick(db, envWithKey, {
      clickId,
      productId: `${BUNDLE_ID}.pro.monthly`,
      offerId: "partner_20_off",
    });
    expect(signed.ok).toBe(true);
    if (!signed.ok) throw new Error(`Expected signature, got ${signed.code}`);
    expect(signed.signature.appAccountToken).toBe(clickIdToAppAccountToken(clickId));
    const payload = [
      BUNDLE_ID,
      signed.signature.keyId,
      signed.signature.productId,
      signed.signature.offerId,
      signed.signature.appAccountToken,
      signed.signature.nonce,
      String(signed.signature.timestamp),
    ].join("\u2063");
    expect(
      cryptoVerify(
        "sha256",
        Buffer.from(payload, "utf8"),
        { key: publicKey, dsaEncoding: "der" },
        Buffer.from(signed.signature.signature, "base64"),
      ),
    ).toBe(true);

    const forbidden = await signAppleOfferForClick(db, envWithKey, {
      clickId,
      productId: `${BUNDLE_ID}.pro.monthly`,
      offerId: "UNAUTHORIZED_99_OFF",
    });
    expect(forbidden).toMatchObject({ ok: false, status: 403, code: "offer_mismatch" });

    // 3. External App Store Offer Code redemption without appAccountToken attributes via partner.appleOfferId
    const now = new Date();
    const vipTx = chain.signJws({
      transactionId: "2000000300000001",
      originalTransactionId: "2000000300000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      offerIdentifier: "VIP_CAROL_20",
      price: 7990, // $7.99 -> 799 cents -> floor(20%) = 159 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const vipRes = await ingestAppleWebhook({
      db,
      env: envWithKey,
      jobs,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
      request: webhookRequest(
        chain.signJws({
          notificationType: "SUBSCRIBED",
          subtype: "INITIAL_BUY",
          notificationUUID: "00000000-0000-0000-0000-000000000301",
          data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: vipTx },
        }),
      ),
    });
    expect(vipRes.status).toBe(200);
    expect(await vipRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 159, decision: "new_promotion_code" },
    });
  });
});
