import { generateKeyPairSync } from "node:crypto";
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
} from "~/server/billing/providers/apple-iap/config";
import { listBillingProviderEvents } from "~/server/billing/canonical";
import { bindMobileAttributionToken } from "~/server/billing/mobile-attribution";
import {
  ingestAppleWebhook,
  reportAppleConversion,
  syncAppleNotificationHistory,
} from "~/server/billing/providers/apple-iap/process";
import type { Database } from "~/server/db/index";
import {
  billingProviderConfigs,
  billingProviderEvents,
  clicks,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  programEligibleProducts,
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
import {
  APPLE_CONVERSION_PATH,
  APPLE_SYNC_PATH,
  APPLE_WEBHOOK_PATH,
  inOrder,
  type RecordedFixture,
  replay,
  reordered,
  resetReplayDatabase,
  snapshotSetup,
} from "../recorded/replay";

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

function appleWebhookRequest(body: string): Request {
  return new Request("https://rewards.example.com/api/webhooks/billing/apple_iap", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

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
  const chain = createTestAppleChain();
  const ecPrivateKeyPem = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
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
    await Promise.all([
      db.delete(billingProviderEvents),
      db.delete(billingProviderConfigs),
      db.delete(mobileAttributionTokens),
    ]);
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

  it("handles reportAppleConversion (purchase, renewal, refund via revocationDate, Family Sharing) + 12h Get Notification History reconciliation without double-earning", async () => {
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
    const purchaseRes = await reportAppleConversion({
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
    expect(items[0]?.productId).toBe(`${BUNDLE_ID}.pro.monthly`);

    // Family Sharing copy is ignored cleanly
    const familyRes = await reportAppleConversion({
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

    // 3. Refund reported directly via reportAppleConversion (when Apple marks revocationDate)
    // reverses pending tx1: Apple can take a refund back, so the commission is not voided
    txStore["2000000100000001"] = tx1Refunded;
    const refundRes = await reportAppleConversion({
      ...opts,
      transactionId: "2000000100000001",
    });
    expect(refundRes).toMatchObject({
      ok: true,
      type: "REFUND",
      outcome: { result: "reversed", amount: -entry1!.amount },
    });
    const reversalsOfTx1 = () =>
      db.select().from(commissionEntries).where(eq(commissionEntries.reversesEntryId, entry1!.id));
    expect((await reversalsOfTx1()).map((entry) => entry.state)).toEqual(["pending"]);

    // 3b. Apple takes the refund back (REFUND_REVERSED): the reversal is voided, the commission back
    const refundReversedPayload = chain.signJws({
      notificationType: "REFUND_REVERSED",
      notificationUUID: "00000000-0000-0000-0000-000000000007",
      version: "2.0",
      signedDate: now.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: tx1 },
    });
    const reversedSync = await syncAppleNotificationHistory({
      ...opts,
      client: makeFakeAppleClient({
        historyPages: [[{ signedPayload: refundReversedPayload, sendAttempts: [] }]],
      }),
      skipDateCheck: true,
    });
    expect(reversedSync).toMatchObject({ processed: 1, failed: 0 });
    const [restoredReversal] = await reversalsOfTx1();
    expect(restoredReversal).toMatchObject({ state: "void", voidReason: "refund_reversed" });
    const [restoredEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, entry1!.id));
    expect(restoredEntry?.state).toBe("pending");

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
      .where(eq(referrals.customerKey, "apple:2000000100000001"));
    expect(refRow?.subscriptionStatus).toBe("expired");
    expect(refRow?.subscriptionEndedAt).not.toBeNull();

    // Event log tracks all processed transaction reports + history notifications
    const events = await listBillingProviderEvents(db, "apple_iap");
    expect(events).toHaveLength(8);

    await disconnectAppleIapConfig(db, BASE_ENV, "usr_owner");
    expect((await readAppleIapConfig(db, BASE_ENV)).enabled).toBe(false);
  });

  it("supports custom user UUID binding via mobile_attribution_tokens and $0 free trials converting on renewal", async () => {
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
    const trialRes = await reportAppleConversion({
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
    const paidRes = await reportAppleConversion({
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

  it("an upgrade earns on its new transaction from the notification alone; a downgrade waits for the renewal", async () => {
    const { partnerId, clickId } = await seedPartnerAndClick("uma");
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
    const now = new Date();
    const tx = (id: string, product: string, price: number, at: number) =>
      chain.signJws({
        transactionId: id,
        originalTransactionId: "2000000300000001",
        bundleId: BUNDLE_ID,
        productId: `${BUNDLE_ID}.${product}`,
        type: "Auto-Renewable Subscription",
        transactionReason: "PURCHASE",
        inAppOwnershipType: "PURCHASED",
        appAccountToken,
        price,
        currency: "USD",
        environment: "Sandbox",
        purchaseDate: now.getTime() + at,
      });
    const standard = tx("2000000300000001", "standard.monthly", 4990, 0);
    const pro = tx("2000000300000002", "pro.monthly", 9990, 60_000);
    const notify = (uuid: string, type: string, subtype: string, signedTransactionInfo: string) =>
      chain.signJws({
        notificationType: type,
        subtype,
        notificationUUID: uuid,
        version: "2.0",
        signedDate: now.getTime() + 60_000,
        data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo },
      });
    const client = makeFakeAppleClient({
      transactions: { "2000000300000001": standard, "2000000300000002": pro },
      historyPages: [
        [
          {
            signedPayload: notify(
              "00000000-0000-0000-0000-000000000301",
              "SUBSCRIBED",
              "INITIAL_BUY",
              standard,
            ),
            sendAttempts: [],
          },
          {
            signedPayload: notify(
              "00000000-0000-0000-0000-000000000302",
              "DID_CHANGE_RENEWAL_PREF",
              "UPGRADE",
              pro,
            ),
            sendAttempts: [],
          },
          {
            // Back to standard: it takes effect at the next renewal, which earns then.
            signedPayload: notify(
              "00000000-0000-0000-0000-000000000303",
              "DID_CHANGE_RENEWAL_PREF",
              "DOWNGRADE",
              pro,
            ),
            sendAttempts: [],
          },
        ],
      ],
    });
    const sync = await syncAppleNotificationHistory({
      db,
      env: BASE_ENV,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    });
    expect(sync).toMatchObject({ fetched: 3, processed: 3, failed: 0 });
    const earnings = (await db.select().from(commissionEntries))
      .filter((row) => row.partnerId === partnerId)
      .map((row) => `${row.paymentKey} ${row.amount} ${row.state}`)
      .toSorted();
    // 20% of $4.99 and of $9.99, on one referral.
    expect(earnings).toEqual([
      "apple:2000000300000001 99 pending",
      "apple:2000000300000002 199 pending",
    ]);
  });

  it("rejects untrusted signatures, environment mismatch, bundleId mismatch, and missing transactions", async () => {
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
    const untrustedRes = await reportAppleConversion({
      db,
      env: envLive,
      jobs,
      client,
      transactionId: "2000000900000001",
    });
    expect(untrustedRes).toMatchObject({ ok: false, status: 400, code: "untrusted_root" });

    // Rejects Sandbox transaction when configured for Live (Production)
    const envMismatchRes = await reportAppleConversion({
      db,
      env: envLive,
      jobs,
      client,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000900000001",
    });
    expect(envMismatchRes).toMatchObject({ ok: false, status: 400, code: "environment_mismatch" });

    // Rejects wrong bundleId
    const bundleMismatchRes = await reportAppleConversion({
      db,
      env: envLive,
      jobs,
      client,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000900000002",
    });
    expect(bundleMismatchRes).toMatchObject({ ok: false, status: 400, code: "bundle_id_mismatch" });

    // Unknown Apple transaction -> 404
    const notFoundRes = await reportAppleConversion({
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

  it("exposes program mobileOffers, and an Apple offerIdentifier alone credits nobody", async () => {
    const privateKeyPem = ecPrivateKeyPem;

    await db
      .update(programs)
      .set({ appleOfferId: "pro_yearly_referral", googlePlayOfferId: "partner-20-off" })
      .where(eq(programs.id, programId));

    const { clickId } = await seedPartnerAndClick("carol");

    const referralInfo = await referralForClick(db, clickId);
    expect(referralInfo?.mobileOffers).toEqual({
      appleOfferId: "pro_yearly_referral",
      googlePlayOfferId: "partner-20-off",
      apple: [],
      googlePlay: [],
    });

    const envWithKey: AppleIapEnv = {
      ...BASE_ENV,
      APPLE_IAP_BUNDLE_ID: BUNDLE_ID,
      APPLE_IAP_KEY_ID: "HGQ5L79GPT",
      APPLE_IAP_ISSUER_ID: "2721d40f-17b2-4792-8b93-8cde24d66872",
      APPLE_IAP_PRIVATE_KEY: privateKeyPem,
      APPLE_IAP_MODE: "sandbox",
    };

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
    const vipRes = await reportAppleConversion({
      db,
      env: envWithKey,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
      transactionId: "2000000300000001",
    });
    // Partner-level Offer Codes are not supported: without a click or code, nobody earns.
    expect(vipRes).toMatchObject({ ok: true });
    expect(vipRes.ok && vipRes.outcome?.result).not.toBe("earned");
  });

  it("verifies and binds inline externalAccountId + attributionId on reportAppleConversion, rejecting mismatches and retro-attributions", async () => {
    const privateKeyPem = ecPrivateKeyPem;
    const { clickId } = await seedPartnerAndClick("inlineapple");
    const envWithKey: AppleIapEnv = {
      ...BASE_ENV,
      APPLE_IAP_BUNDLE_ID: BUNDLE_ID,
      APPLE_IAP_KEY_ID: "HGQ5L79GPT",
      APPLE_IAP_ISSUER_ID: "11111111-2222-3333-4444-555555555555",
      APPLE_IAP_PRIVATE_KEY: privateKeyPem,
      APPLE_IAP_MODE: "sandbox",
    };

    const now = new Date();
    const userUuid = "99999999-aaaa-4bbb-8ccc-dddddddddddd";

    const txMismatch = chain.signJws({
      transactionId: "2000000400000001",
      originalTransactionId: "2000000400000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      appAccountToken: userUuid,
      price: 10000,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const txRetro = chain.signJws({
      transactionId: "2000000400000002",
      originalTransactionId: "2000000400000002",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      appAccountToken: userUuid,
      price: 10000,
      currency: "USD",
      environment: "Sandbox",
      // Purchased 1 hour BEFORE click was created -> must reject retro-attribution!
      purchaseDate: now.getTime() - 60 * 60 * 1000,
    });
    const txValid = chain.signJws({
      transactionId: "2000000400000003",
      originalTransactionId: "2000000400000003",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      appAccountToken: userUuid,
      price: 10000, // $10.00 -> 200 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 10_000,
    });
    const txLater = chain.signJws({
      transactionId: "2000000400000004",
      originalTransactionId: "2000000400000004",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.yearly`,
      type: "Auto-Renewable Subscription",
      appAccountToken: userUuid,
      price: 20000, // $20.00 -> 400 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime() + 20_000,
    });

    const client = makeFakeAppleClient({
      transactions: {
        "2000000400000001": txMismatch,
        "2000000400000002": txRetro,
        "2000000400000003": txValid,
        "2000000400000004": txLater,
      },
    });
    const baseOpts = {
      db,
      env: envWithKey,
      jobs,
      client,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    };

    // 1. Wrong externalAccountId -> rejected (no_signal, prevents transactionId guessing hijack)
    const mismatchRes = await reportAppleConversion({
      ...baseOpts,
      transactionId: "2000000400000001",
      attributionId: clickId,
      externalAccountId: "00000000-0000-4000-8000-000000000000",
    });
    expect(mismatchRes).toMatchObject({
      ok: true,
      outcome: { result: "unattributed", reason: "no_signal" },
    });

    // 2. Retro-attribution (purchaseDate < click.createdAt) -> rejected
    const retroRes = await reportAppleConversion({
      ...baseOpts,
      transactionId: "2000000400000002",
      attributionId: clickId,
      externalAccountId: userUuid,
    });
    expect(retroRes).toMatchObject({
      ok: true,
      outcome: { result: "unattributed", reason: "no_signal" },
    });

    // 3. Matching externalAccountId + pre-purchase click -> succeeds AND persists mapping!
    const validRes = await reportAppleConversion({
      ...baseOpts,
      transactionId: "2000000400000003",
      attributionId: clickId,
      externalAccountId: userUuid.toUpperCase(), // case-insensitive UUID match
    });
    expect(validRes).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 200, currency: "usd" },
    });

    // 4. Subsequent separate subscription for same userUuid resolves automatically without passing attributionId!
    const laterRes = await reportAppleConversion({
      ...baseOpts,
      transactionId: "2000000400000004",
    });
    expect(laterRes).toMatchObject({
      ok: true,
      outcome: { result: "earned", amount: 400, currency: "usd" },
    });
  });

  it("supports real-time ingestAppleWebhook (OFFER_REDEEMED, REFUND -> REFUND_REVERSED, 400/413 guards), keeps sync cursor on failed history items, and ignores Stripe product filter", async () => {
    const { clickId } = await seedPartnerAndClick("whapple");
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

    // Setting Stripe-only eligibleStripeProductIds must NOT block mobile Apple SKUs.
    await db
      .insert(programEligibleProducts)
      .values({ programId, stripeProductId: "prod_pro_only" })
      .onConflictDoNothing();

    const now = new Date();
    const offerTx = chain.signJws({
      transactionId: "2000000500000001",
      originalTransactionId: "2000000500000001",
      bundleId: BUNDLE_ID,
      productId: `${BUNDLE_ID}.pro.monthly`,
      type: "Auto-Renewable Subscription",
      inAppOwnershipType: "PURCHASED",
      appAccountToken,
      price: 5000, // $5.00 -> 100 cents
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: now.getTime(),
    });
    const offerPayload = chain.signJws({
      notificationType: "OFFER_REDEEMED",
      subtype: "INITIAL_BUY",
      notificationUUID: "00000000-0000-0000-0000-000000000501",
      version: "2.0",
      signedDate: now.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: offerTx },
    });

    // Rejects invalid payloads (400) and oversize payloads (413)
    expect(
      (
        await ingestAppleWebhook({
          request: appleWebhookRequest("not-json"),
          db,
          env: BASE_ENV,
          jobs,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await ingestAppleWebhook({
          request: appleWebhookRequest(JSON.stringify({})),
          db,
          env: BASE_ENV,
          jobs,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await ingestAppleWebhook({
          request: appleWebhookRequest("x".repeat(1024 * 1024 + 1)),
          db,
          env: BASE_ENV,
          jobs,
        })
      ).status,
    ).toBe(413);

    // OFFER_REDEEMED earns via real-time webhook despite programEligibleProducts containing prod_pro_only
    const okRes = await ingestAppleWebhook({
      request: appleWebhookRequest(JSON.stringify({ signedPayload: offerPayload })),
      db,
      env: BASE_ENV,
      jobs,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({
      received: true,
      duplicate: false,
      type: "OFFER_REDEEMED",
      outcome: { result: "earned", amount: 100, currency: "usd" },
    });

    // Duplicate delivery is acknowledged cleanly
    const dupRes = await ingestAppleWebhook({
      request: appleWebhookRequest(JSON.stringify({ signedPayload: offerPayload })),
      db,
      env: BASE_ENV,
      jobs,
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    });
    expect(await dupRes.json()).toMatchObject({ received: true, duplicate: true });

    // syncAppleNotificationHistory does NOT advance lastSyncedAt when any notification fails verification
    const syncFail = await syncAppleNotificationHistory({
      db,
      env: BASE_ENV,
      jobs,
      client: makeFakeAppleClient({
        historyPages: [[{ signedPayload: "bad.jws.token", sendAttempts: [] }]],
      }),
      now: () => now,
      trustedRootFingerprints: [chain.rootFingerprint],
    });
    expect(syncFail).toMatchObject({ fetched: 1, failed: 1, syncedAt: null });
    expect((await readAppleIapConfig(db, BASE_ENV)).lastSyncedAt).toBeNull();

    await db
      .delete(programEligibleProducts)
      .where(eq(programEligibleProducts.programId, programId));
  });

  it("attributes from store notifications alone once the app's user id is bound, keeps an active subscriber with their partner, and moves a lapsed one who returns with another partner's code", async () => {
    await saveAppleIapConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      bundleId: BUNDLE_ID,
      keyId: "HGQ5L79GPT",
      issuerId: "2721d40f-17b2-4792-8b93-8cde24d66872",
      privateKeyPem: DUMMY_KEY_PEM,
      actorUserId: "usr_owner",
    });
    const now = new Date();
    const day = 86_400_000;
    const at = (offsetDays: number) => now.getTime() + offsetDays * day;
    // The app's own user id, which it passes to StoreKit as appAccountToken itself.
    const userUuid = "5c6f0d8e-3b1a-4c2d-9e8f-7a6b5c4d3e2f";
    const otid = "2000000600000001";

    let seq = 0;
    async function notify(notificationType: string, subtype: string, tx: Record<string, unknown>) {
      seq += 1;
      const signedTransactionInfo = chain.signJws({
        bundleId: BUNDLE_ID,
        productId: `${BUNDLE_ID}.pro.monthly`,
        type: "Auto-Renewable Subscription",
        inAppOwnershipType: "PURCHASED",
        appAccountToken: userUuid,
        price: 9990,
        currency: "USD",
        environment: "Sandbox",
        ...tx,
      });
      const signedPayload = chain.signJws({
        notificationType,
        subtype,
        notificationUUID: `00000000-0000-0000-0000-${String(600 + seq).padStart(12, "0")}`,
        version: "2.0",
        signedDate: now.getTime(),
        data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo },
      });
      const res = await ingestAppleWebhook({
        request: appleWebhookRequest(JSON.stringify({ signedPayload })),
        db,
        env: BASE_ENV,
        jobs,
        now: () => now,
        trustedRootFingerprints: [chain.rootFingerprint],
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
    }
    // Binds the app's user id to a click as the SDK does when a code is entered, at that time.
    async function bindAt(externalAccountId: string, clickId: string, offsetDays: number) {
      await bindMobileAttributionToken(db, { platform: "ios", externalAccountId, clickId });
      await db
        .update(clicks)
        .set({ createdAt: new Date(at(offsetDays)) })
        .where(eq(clicks.id, clickId));
      await db
        .update(mobileAttributionTokens)
        .set({ createdAt: new Date(at(offsetDays)), updatedAt: new Date(at(offsetDays)) })
        .where(eq(mobileAttributionTokens.externalAccountId, externalAccountId));
    }
    async function referralOf(customerKey: string) {
      const [row] = await db.select().from(referrals).where(eq(referrals.customerKey, customerKey));
      return row;
    }

    // The code was entered on the paywall 30 days ago, before the first purchase.
    const alice = await seedPartnerAndClick("rcalice");
    await bindAt(userUuid, alice.clickId, -30);

    // No app report at all: the notification alone attributes the purchase and its renewal.
    expect(
      await notify("SUBSCRIBED", "INITIAL_BUY", {
        transactionId: "2000000600000001",
        originalTransactionId: otid,
        transactionReason: "PURCHASE",
        purchaseDate: at(-20),
        originalPurchaseDate: at(-20),
      }),
    ).toMatchObject({ result: "earned", decision: "new_click" });
    expect((await referralOf(`apple:${otid}`))?.partnerId).toBe(alice.partnerId);

    // A code entered while subscribed never takes the subscription over.
    const carol = await seedPartnerAndClick("rccarol");
    await bindAt(userUuid, carol.clickId, -15);
    expect(
      await notify("DID_RENEW", "", {
        transactionId: "2000000600000002",
        originalTransactionId: otid,
        transactionReason: "RENEWAL",
        purchaseDate: at(-10),
        originalPurchaseDate: at(-20),
      }),
    ).toMatchObject({ result: "earned", decision: "existing" });
    expect((await referralOf(`apple:${otid}`))?.partnerId).toBe(alice.partnerId);

    // The subscription lapses; the user later comes back with Bob's code and subscribes again.
    expect(
      await notify("EXPIRED", "VOLUNTARY", {
        transactionId: "2000000600000002",
        originalTransactionId: otid,
        transactionReason: "RENEWAL",
        purchaseDate: at(-10),
        originalPurchaseDate: at(-20),
      }),
    ).toMatchObject({ result: "subscription_ended" });
    const bob = await seedPartnerAndClick("rcbob");
    await bindAt(userUuid, bob.clickId, -1);
    expect(
      await notify("SUBSCRIBED", "RESUBSCRIBE", {
        transactionId: "2000000600000003",
        originalTransactionId: otid,
        transactionReason: "PURCHASE",
        purchaseDate: at(0) + 60_000,
        originalPurchaseDate: at(-20),
      }),
    ).toMatchObject({ result: "earned", decision: "reattributed_click" });
    const bobReferral = await referralOf(`apple:${otid}`);
    expect(bobReferral).toMatchObject({ partnerId: bob.partnerId, subscriptionStatus: "active" });
    // Alice keeps her referral and the commissions it earned.
    const aliceReferrals = await db
      .select()
      .from(referrals)
      .where(eq(referrals.partnerId, alice.partnerId));
    expect(aliceReferrals).toHaveLength(1);
    expect(aliceReferrals[0]?.customerKey).toBe(`apple:${otid}#${aliceReferrals[0]?.id}`);
    expect(
      await db
        .select()
        .from(commissionEntries)
        .where(eq(commissionEntries.referralId, aliceReferrals[0]!.id)),
    ).toHaveLength(2);

    // Bob's renewals follow.
    expect(
      await notify("DID_RENEW", "", {
        transactionId: "2000000600000004",
        originalTransactionId: otid,
        transactionReason: "RENEWAL",
        purchaseDate: at(0) + 2 * 60_000,
        originalPurchaseDate: at(-20),
      }),
    ).toMatchObject({ result: "earned", decision: "existing", referralId: bobReferral?.id });

    // A subscriber who bought without a code cannot claim renewals by entering one afterwards.
    const lateUser = "6d7e8f90-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
    const lateOtid = "2000000700000001";
    const lateTx = {
      appAccountToken: lateUser,
      originalTransactionId: lateOtid,
      originalPurchaseDate: at(-5),
    };
    expect(
      await notify("SUBSCRIBED", "INITIAL_BUY", {
        ...lateTx,
        transactionId: lateOtid,
        transactionReason: "PURCHASE",
        purchaseDate: at(-5),
      }),
    ).toMatchObject({ result: "unattributed", reason: "no_signal" });
    const dave = await seedPartnerAndClick("rcdave");
    await bindAt(lateUser, dave.clickId, -2);
    expect(
      await notify("DID_RENEW", "", {
        ...lateTx,
        transactionId: "2000000700000002",
        transactionReason: "RENEWAL",
        purchaseDate: at(0) + 60_000,
      }),
    ).toMatchObject({ result: "unattributed", reason: "click_after_purchase" });
  });

  it("replays recorded apple_iap conversion, sync, and webhook deliveries identically across orders", async () => {
    const { clickId } = await seedPartnerAndClick("replayapple");
    const partnerEmail = "replayapple@example.com";
    const now = new Date();
    const t0 = now.toISOString();
    const t1 = new Date(now.getTime() + 1_000).toISOString();
    const t2 = new Date(now.getTime() + 10_000).toISOString();
    const t3 = new Date(now.getTime() + 20_000).toISOString();
    const appUserUuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

    const txInit = chain.signJws({
      transactionId: "tx_rep_1",
      originalTransactionId: "orig_rep_1",
      bundleId: BUNDLE_ID,
      productId: "pro_monthly",
      type: "Auto-Renewable Subscription",
      inAppOwnershipType: "PURCHASED",
      appAccountToken: appUserUuid,
      price: 10000,
      currency: "USD",
      purchaseDate: now.getTime(),
      expiresDate: now.getTime() + 86_400_000,
      environment: "Sandbox",
    });
    const notifSub = chain.signJws({
      notificationType: "SUBSCRIBED",
      subtype: "INITIAL_BUY",
      notificationUUID: "00000000-0000-0000-0000-000000000601",
      version: "2.0",
      signedDate: now.getTime(),
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: txInit },
    });
    const txUpgrade = chain.signJws({
      transactionId: "tx_rep_2",
      originalTransactionId: "orig_rep_1",
      bundleId: BUNDLE_ID,
      productId: "pro_yearly",
      type: "Auto-Renewable Subscription",
      inAppOwnershipType: "PURCHASED",
      appAccountToken: appUserUuid,
      price: 50000,
      currency: "USD",
      purchaseDate: now.getTime() + 10_000,
      expiresDate: now.getTime() + 365 * 86_400_000,
      environment: "Sandbox",
    });
    const notifUpgrade = chain.signJws({
      notificationType: "DID_CHANGE_RENEWAL_PREF",
      subtype: "UPGRADE",
      notificationUUID: "00000000-0000-0000-0000-000000000602",
      version: "2.0",
      signedDate: now.getTime() + 10_000,
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedTransactionInfo: txUpgrade },
    });
    const renewalExpired = chain.signJws({
      originalTransactionId: "orig_rep_1",
      productId: "pro_yearly",
      autoRenewStatus: 0,
      expirationIntent: 1,
      environment: "Sandbox",
    });
    const notifExpired = chain.signJws({
      notificationType: "EXPIRED",
      subtype: "VOLUNTARY",
      notificationUUID: "00000000-0000-0000-0000-000000000603",
      version: "2.0",
      signedDate: now.getTime() + 20_000,
      data: { bundleId: BUNDLE_ID, environment: "Sandbox", signedRenewalInfo: renewalExpired },
    });

    const fixture: RecordedFixture = {
      version: 1,
      provider: "apple_iap",
      scenario: "synthetic apple_iap replay verification",
      endedAt: t3,
      partnerEmails: [partnerEmail],
      setup: await snapshotSetup(db),
      appleBundleId: BUNDLE_ID,
      appleApi: [
        {
          recordedAt: t0,
          method: "GET",
          path: "/inApps/v1/transactions/tx_rep_1",
          status: 200,
          body: JSON.stringify({ signedTransactionInfo: txInit }),
        },
        {
          recordedAt: t0,
          method: "POST",
          path: "/inApps/v1/notifications/history",
          status: 200,
          body: JSON.stringify({ signedPayload: notifSub, sendAttempts: [] }),
        },
        {
          recordedAt: t2,
          method: "POST",
          path: "/inApps/v1/notifications/history",
          status: 200,
          body: JSON.stringify({ signedPayload: notifUpgrade, sendAttempts: [] }),
        },
      ],
      events: [
        {
          receivedAt: t0,
          path: APPLE_CONVERSION_PATH,
          body: JSON.stringify({
            platform: "ios",
            transactionId: "tx_rep_1",
            attributionId: clickId,
            externalAccountId: appUserUuid,
          }),
        },
        {
          receivedAt: t1,
          path: APPLE_SYNC_PATH,
          body: JSON.stringify({ startDateMs: now.getTime() - 60_000 }),
        },
        {
          receivedAt: t2,
          path: APPLE_SYNC_PATH,
          body: JSON.stringify({ startDateMs: now.getTime() - 60_000 }),
        },
        {
          receivedAt: t3,
          path: APPLE_WEBHOOK_PATH,
          body: JSON.stringify({ signedPayload: notifExpired }),
        },
      ],
      expected: [
        {
          customerKey: "apple:orig_rep_1",
          partnerEmail,
          clickId,
          subscriptionStatus: "expired",
          ended: true,
          entries: [
            "earning 1000 usd pending apple:tx_rep_2",
            "earning 200 usd pending apple:tx_rep_1",
          ],
        },
      ],
    };

    const replayOpts = {
      skipSetup: true,
      trustedRootFingerprints: [chain.rootFingerprint],
    };

    const scratch = await createTestDatabase();
    try {
      await resetReplayDatabase(scratch.db, fixture);
      const resOrdered = await replay(
        scratch.db,
        fixture,
        inOrder(fixture.events),
        null,
        replayOpts,
      );
      expect(resOrdered.failed).toEqual([]);
      expect(resOrdered.ledger).toEqual(fixture.expected);

      await resetReplayDatabase(scratch.db, fixture, { skipStaticSetup: true });
      const resShuffled = await replay(
        scratch.db,
        fixture,
        reordered(fixture.events, { seed: 1, duplicate: true }),
        null,
        replayOpts,
      );
      expect(resShuffled.failed).toEqual([]);
      expect(resShuffled.ledger).toEqual(fixture.expected);
    } finally {
      await scratch.drop();
    }
    // It creates a scratch database from the template inside the test; with the whole suite
    // creating theirs at the same time, Postgres queues CREATE DATABASE for seconds.
  }, 30_000);
});
