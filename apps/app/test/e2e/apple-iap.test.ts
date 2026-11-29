import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import {
  AppleAppStoreApiError,
  type AppleAppStoreClient,
  type AppleNotificationHistoryItem,
  clickIdToAppAccountToken,
} from "@betterrewards/apple-iap";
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
  listBillingProviderEvents,
  reportAppleTransaction,
  signAppleOfferForClick,
  syncAppleNotificationHistory,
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
const DUMMY_KEY_PEM = "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----";
const BASE_ENV: AppleIapEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  APPLE_IAP_KEY_ID: undefined,
  APPLE_IAP_ISSUER_ID: undefined,
  APPLE_IAP_BUNDLE_ID: undefined,
  APPLE_IAP_PRIVATE_KEY: undefined,
  APPLE_IAP_MODE: undefined,
};

function makeFakeAppleClient(input: {
  transactions?: Record<string, string>;
  historyPages?: AppleNotificationHistoryItem[][];
}): AppleAppStoreClient {
  const transactions = input.transactions ?? {};
  const pages = input.historyPages ?? [[]];
  return {
    baseUrl: "https://api.storekit-sandbox.itunes.apple.com",
    environment: "Sandbox",
    async verifyCredentials() {
      return { authenticated: true, environment: "Sandbox", bundleId: BUNDLE_ID };
    },
    async requestTestNotification() {
      return { testNotificationToken: "unused" };
    },
    async getTestNotificationStatus() {
      return {};
    },
    async getTransactionInfo(transactionId: string) {
      const signed = transactions[transactionId];
      if (!signed) {
        throw new AppleAppStoreApiError(404, 4040010, "Transaction id not found.");
      }
      return { signedTransactionInfo: signed };
    },
    async getNotificationHistory(req) {
      const pageIdx = req.paginationToken ? Number(req.paginationToken) : 0;
      const items = pages[pageIdx] ?? [];
      const nextIdx = pageIdx + 1;
      const hasMore = nextIdx < pages.length;
      return {
        paginationToken: hasMore ? String(nextIdx) : null,
        hasMore,
        notificationHistory: items,
      };
    },
  };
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

  it("handles reportAppleTransaction (purchase, renewal, refund via revocationDate, Family Sharing) + 12h Get Notification History reconciliation without double-earning", async () => {
    const chain = createTestAppleChain();
    const { partnerId, clickId } = await seedPartnerAndClick("alice");
    const appAccountToken = clickIdToAppAccountToken(clickId)!;

    await saveAppleIapConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      bundleId: BUNDLE_ID,
      keyId: "HGQ5L79GPT",
      issuerId: "2721d40f-17b2-4792-8b93-8cde24d66872",
      privateKeyPem: DUMMY_KEY_PEM,
      actorUserId: "usr_owner",
    });

    const loaded = await readAppleIapConfig(db, BASE_ENV);
    expect(loaded.enabled).toBe(true);
    expect(loaded.environment).toBe("Sandbox");
    expect(loaded.bundleId).toBe(BUNDLE_ID);
    expect(loaded.privateKeyPem).toContain("BEGIN PRIVATE KEY");

    const now = new Date();
    const tx1 = chain.signJws({
      transactionId: "2000000100000001",
      originalTransactionId: "2000000100000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      transactionReason: "PURCHASE",
      inAppOwnershipType: "PURCHASED",
      appAccountToken,
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const tx1Refunded = chain.signJws({
      transactionId: "2000000100000001",
      originalTransactionId: "2000000100000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      transactionReason: "PURCHASE",
      inAppOwnershipType: "PURCHASED",
      appAccountToken,
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
      revocationDate: now.getTime() + 120_000,
      revocationReason: 0,
    });
    const tx2 = chain.signJws({
      transactionId: "2000000100000002",
      originalTransactionId: "2000000100000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      transactionReason: "RENEWAL",
      inAppOwnershipType: "PURCHASED",
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 60_000,
    });
    const txFamily = chain.signJws({
      transactionId: "2000000100000099",
      originalTransactionId: "2000000100000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      inAppOwnershipType: "FAMILY_SHARED",
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 70_000,
    });

    const txStore: Record<string, string> = {
      "2000000100000001": tx1,
      "2000000100000099": txFamily,
    };

    const subPayload = chain.signJws({
      notificationType: "SUBSCRIBED",
      subtype: "INITIAL_BUY",
      notificationUUID: "00000000-0000-0000-0000-000000000002",
      version: "2.0",
      signedDate: now.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx1 },
    });
    const renewPayload = chain.signJws({
      notificationType: "DID_RENEW",
      notificationUUID: "00000000-0000-0000-0000-000000000003",
      version: "2.0",
      signedDate: now.getTime() + 60_000,
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx2 },
    });

    const client = makeFakeAppleClient({
      transactions: txStore,
      historyPages: [
        [{ signedPayload: subPayload, sendAttempts: [] }],
        [{ signedPayload: renewPayload, sendAttempts: [] }],
      ],
    });

    const opts = {
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    };

    // 1. Primary path: App reports tx1 right after purchase -> instant 199 cents commission
    const purchaseRes = await reportAppleTransaction({
      ...opts,
      transactionId: "2000000100000001",
    });
    expect(purchaseRes).toMatchObject({
      ok: true,
      duplicate: false,
      type: "SUBSCRIBED",
      outcome: { result: "earned", amount: 199, currency: "usd" },
    });
    expect(sentJobs).toHaveLength(1);

    const [entry1] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "apple:2000000100000001"));
    expect(entry1?.partnerId).toBe(partnerId);
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entry1!.id));
    expect(items[0]?.stripeProductId).toBe(`${BUNDLE_ID}.pro.monthly`);

    // Family Sharing copy is ignored cleanly
    const familyRes = await reportAppleTransaction({
      ...opts,
      transactionId: "2000000100000099",
    });
    expect(familyRes).toMatchObject({
      ok: true,
      outcome: { result: "ignored", reason: "family_shared" },
    });

    // 2. 12h Get Notification History sync runs across 2 pages:
    //    - Page 1 SUBSCRIBED (tx1) sees payment_key already_earned -> zero double earning!
    //    - Page 2 DID_RENEW (tx2) books silent renewal commission!
    const syncRes = await syncAppleNotificationHistory(opts);
    expect(syncRes).toMatchObject({
      skipped: false,
      fetched: 2,
      processed: 2,
      duplicates: 0,
      failed: 0,
    });
    expect(syncRes.syncedAt).not.toBeNull();
    expect((await readAppleIapConfig(db, BASE_ENV)).lastSyncedAt).toBe(syncRes.syncedAt);
    expect(sentJobs).toHaveLength(2); // tx1 + tx2 only (NOT duplicated by SUBSCRIBED history)

    // Re-running history sync deduplicates by notificationUUID
    const syncDupRes = await syncAppleNotificationHistory(opts);
    expect(syncDupRes).toMatchObject({ fetched: 2, processed: 0, duplicates: 2, failed: 0 });

    // 3. Refund reported directly via reportAppleTransaction (when Apple marks revocationDate) voids pending tx1
    txStore["2000000100000001"] = tx1Refunded;
    const refundRes = await reportAppleTransaction({
      ...opts,
      transactionId: "2000000100000001",
    });
    expect(refundRes).toMatchObject({
      ok: true,
      type: "REFUND",
      outcome: { result: "voided" },
    });
    const [voidedEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, entry1!.id));
    expect(voidedEntry?.state).toBe("void");
    expect(voidedEntry?.voidReason).toBe("apple_refund");

    // 4. After hold period approval, REVOKE + EXPIRED via history sync respect Q4 freeze & mark expired
    const afterHold = new Date(now.getTime() + 15 * 86_400_000);
    await approveDue(db, afterHold);

    const revokePayload = chain.signJws({
      notificationType: "REVOKE",
      notificationUUID: "00000000-0000-0000-0000-000000000005",
      version: "2.0",
      signedDate: afterHold.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx2 },
    });
    const expiredPayload = chain.signJws({
      notificationType: "EXPIRED",
      notificationUUID: "00000000-0000-0000-0000-000000000006",
      version: "2.0",
      signedDate: afterHold.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx2 },
    });
    const lateClient = makeFakeAppleClient({
      historyPages: [
        [
          { signedPayload: revokePayload, sendAttempts: [] },
          { signedPayload: expiredPayload, sendAttempts: [] },
        ],
      ],
    });

    const lateSync = await syncAppleNotificationHistory({
      ...opts,
      client: lateClient,
      now: () => afterHold,
      skipDateCheck: true,
    });
    expect(lateSync).toMatchObject({ fetched: 2, processed: 2, failed: 0 });

    const [tx2Entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "apple:2000000100000002"));
    expect(tx2Entry?.state).toBe("approved");

    const [refRow] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.stripeCustomerId, "apple:2000000100000001"));
    expect(refRow?.subscriptionStatus).toBe("expired");
    expect(refRow?.subscriptionEndedAt).not.toBeNull();

    // Event log tracks all processed transaction reports + history notifications
    const events = await listBillingProviderEvents(db, "apple_iap");
    expect(events).toHaveLength(7);

    await disconnectAppleIapConfig(db, BASE_ENV, "usr_owner");
    expect((await readAppleIapConfig(db, BASE_ENV)).enabled).toBe(false);
  });

  it("supports custom user UUID binding via mobile_attribution_tokens and $0 free trials converting on renewal", async () => {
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
      APPLE_IAP_KEY_ID: "HGQ5L79GPT",
      APPLE_IAP_ISSUER_ID: "2721d40f-17b2-4792-8b93-8cde24d66872",
      APPLE_IAP_PRIVATE_KEY: DUMMY_KEY_PEM,
      APPLE_IAP_MODE: "sandbox",
    };

    const now = new Date();
    const trialTx = chain.signJws({
      transactionId: "2000000200000001",
      originalTransactionId: "2000000200000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.yearly`,
      type: "Auto-Renewable Subscription",
      transactionReason: "PURCHASE",
      appAccountToken: customUserUuid,
      price: 0,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const paidTx = chain.signJws({
      transactionId: "2000000200000002",
      originalTransactionId: "2000000200000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.yearly`,
      type: "Auto-Renewable Subscription",
      transactionReason: "RENEWAL",
      price: 59990, // $59.99 -> 5999 cents -> floor(20%) = 1199 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 7 * 86_400_000,
    });

    const client = makeFakeAppleClient({
      transactions: {
        "2000000200000001": trialTx,
        "2000000200000002": paidTx,
      },
    });

    // Free trial ($0) attributes referral without booking a $0 earning
    const trialRes = await reportAppleTransaction({
      db,
      env: envWithApple,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000200000001",
    });
    expect(trialRes).toMatchObject({
      ok: true,
      outcome: { result: "skipped", reason: "nothing_paid" },
    });

    // Paid renewal converts the attributed trial into an earning
    const paidRes = await reportAppleTransaction({
      db,
      env: envWithApple,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000200000002",
    });
    expect(paidRes).toMatchObject({
      ok: true,
      type: "DID_RENEW",
      outcome: { result: "earned", amount: 1199, decision: "existing" },
    });
  });

  it("rejects untrusted signatures, environment mismatch, bundleId mismatch, and missing transactions", async () => {
    const chain = createTestAppleChain();
    const envLive: AppleIapEnv = {
      ...BASE_ENV,
      APPLE_IAP_BUNDLE_ID: BUNDLE_ID,
      APPLE_IAP_KEY_ID: "HGQ5L79GPT",
      APPLE_IAP_ISSUER_ID: "2721d40f-17b2-4792-8b93-8cde24d66872",
      APPLE_IAP_PRIVATE_KEY: DUMMY_KEY_PEM,
      APPLE_IAP_MODE: "live",
    };

    const sandboxTx = chain.signJws({
      transactionId: "2000000900000001",
      originalTransactionId: "2000000900000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
    });
    const wrongBundleTx = chain.signJws({
      transactionId: "2000000900000002",
      originalTransactionId: "2000000900000002",
      bundleId: "com.evil.otherapp",
      productId: "pro.monthly",
      price: 9990,
      currency: "USD",
      environment: "Production",
    });

    const client = makeFakeAppleClient({
      transactions: {
        "2000000900000001": sandboxTx,
        "2000000900000002": wrongBundleTx,
      },
    });

    // Rejects untrusted root when trustedRootFingerprints is not overridden
    const untrustedRes = await reportAppleTransaction({
      db,
      env: envLive,
      jobs,
      client,
      transactionId: "2000000900000001",
    });
    expect(untrustedRes).toMatchObject({ ok: false, status: 400, code: "untrusted_root" });

    // Rejects Sandbox transaction when configured for Live (Production)
    const envMismatchRes = await reportAppleTransaction({
      db,
      env: envLive,
      jobs,
      client,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000900000001",
    });
    expect(envMismatchRes).toMatchObject({ ok: false, status: 400, code: "environment_mismatch" });

    // Rejects wrong bundleId
    const bundleMismatchRes = await reportAppleTransaction({
      db,
      env: envLive,
      jobs,
      client,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000900000002",
    });
    expect(bundleMismatchRes).toMatchObject({ ok: false, status: 400, code: "bundle_id_mismatch" });

    // Unknown Apple transaction -> 404
    const notFoundRes = await reportAppleTransaction({
      db,
      env: envLive,
      jobs,
      client,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "9999999999999999",
    });
    expect(notFoundRes).toMatchObject({ ok: false, status: 404, code: "transaction_not_found" });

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

    const referralInfo = await referralForClick(db, clickId);
    expect(referralInfo?.mobileOffers).toEqual({
      appleOfferId: "partner_20_off",
      googlePlayOfferId: "partner-20-off",
    });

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

    const now = new Date();
    const vipTx = chain.signJws({
      transactionId: "2000000300000001",
      originalTransactionId: "2000000300000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      offerIdentifier: "VIP_CAROL_20",
      price: 7990, // $7.99 -> 799 cents -> floor(20%) = 159 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const client = makeFakeAppleClient({
      transactions: { "2000000300000001": vipTx },
    });
    const vipRes = await reportAppleTransaction({
      db,
      env: envWithKey,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000300000001",
    });
    expect(vipRes).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 159, decision: "new_promotion_code" },
    });
  });
});
