import { CLICK_ENV } from "../helpers/clicks";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listBillingEvents } from "~/server/billing/events";
import {
  disconnectRevenueCatConfig,
  readRevenueCatConfig,
  type RevenueCatEnv,
  saveRevenueCatConfig,
} from "~/server/billing/providers/revenuecat/config";
import { identifyAccount } from "~/server/billing/mobile-attribution";
import { ingestRevenueCatWebhook } from "~/server/billing/providers/revenuecat/process";
import { installCheckClickId } from "~/server/services/install";
import type { Database } from "~/server/db/index";
import {
  billingProviderConfigs,
  billingEvents,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDue } from "~/server/services/ledger";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { createTestDatabase } from "../helpers/test-db";
import { createProgramForTest, createPartnerForTest } from "../helpers/factories";
import { at, NOW } from "../helpers/clock";
import { ledgerOf } from "../helpers/ledger";
import { revenueCatEvent } from "../fixtures/events";

const AUTH_SECRET = "r".repeat(32);
const WEBHOOK_SECRET = "rc_wh_test_secret_123456";

const BASE_ENV: RevenueCatEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  REVENUECAT_WEBHOOK_SECRET: undefined,
  REVENUECAT_MODE: undefined,
};

/** RevenueCat's referral attribute as the app set it at `updatedAt`. */
const referralAttribute = (clickId: string, updatedAt: Date) => ({
  betterrewards_referral: { value: clickId, updated_at_ms: updatedAt.getTime() },
});

describe("RevenueCat billing end-to-end", () => {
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
    programId = await createProgramForTest(db, {
      name: "Murmur Pro Mobile",
      destinationUrl: "https://murmur.app/",
      holdDays: 14,
      attributionWindowDays: 90,
      webProductIds: [],
    });
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    await Promise.all([db.delete(billingEvents), db.delete(billingProviderConfigs)]);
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
        userAgent: "Murmur/1.0 iOS",
      },
    );
    return { partnerId, clickId };
  }

  it("handles TEST, INITIAL_PURCHASE, RENEWAL, refund CANCELLATION (void + frozen), UNSUBSCRIBE, and EXPIRATION", async () => {
    const { partnerId, clickId } = await seedPartnerAndClick("rcalice");

    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });

    const loaded = await readRevenueCatConfig(db, BASE_ENV);
    expect(loaded.enabled).toBe(true);
    expect(loaded.webhookSecret).toBe(WEBHOOK_SECRET);

    const now = NOW;
    const opts = { db, env: BASE_ENV, jobs, now: () => now };

    // 1. TEST event
    const testRes = await ingestRevenueCatWebhook({
      ...opts,
      request: revenueCatEvent(NOW, {
        id: "evt_test_1",
        type: "TEST",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "$RCAnonymousID:test",
      }),
    });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toMatchObject({
      received: true,
      duplicate: false,
      type: "TEST",
      outcome: { result: "test_received" },
    });

    // Duplicate event id is ignored cleanly
    const dupRes = await ingestRevenueCatWebhook({
      ...opts,
      request: revenueCatEvent(NOW, {
        id: "evt_test_1",
        type: "TEST",
        environment: "SANDBOX",
        store: "TEST_STORE",
      }),
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ received: true, duplicate: true });

    // 2. INITIAL_PURCHASE ($9.99 USD -> 20% = 199 cents)
    const initRes = await ingestRevenueCatWebhook({
      ...opts,
      request: revenueCatEvent(NOW, {
        id: "evt_init_1",
        type: "INITIAL_PURCHASE",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_1",
        original_app_user_id: "user_rc_1",
        transaction_id: "txn_rc_001",
        original_transaction_id: "orig_rc_001",
        product_id: "murmur_pro_monthly",
        currency: "USD",
        price_in_purchased_currency: 9.99,
        purchased_at_ms: now.getTime(),
        subscriber_attributes: {
          betterrewards_referral: { value: clickId, updated_at_ms: now.getTime() },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(await initRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 199, currency: "usd" },
    });
    expect(sentJobs).toHaveLength(1);

    const [entry1] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "rc:txn_rc_001"));
    expect(entry1?.partnerId).toBe(partnerId);
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entry1!.id));
    expect(items[0]?.productId).toBe("murmur_pro_monthly");

    // 3. RENEWAL matches existing referral even without subscriber_attributes
    const renewRes = await ingestRevenueCatWebhook({
      ...opts,
      request: revenueCatEvent(NOW, {
        id: "evt_renew_1",
        type: "RENEWAL",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_1",
        original_app_user_id: "user_rc_1",
        transaction_id: "txn_rc_002",
        original_transaction_id: "orig_rc_001",
        product_id: "murmur_pro_monthly",
        currency: "USD",
        price_in_purchased_currency: 9.99,
        purchased_at_ms: now.getTime() + 60_000,
      }),
    });
    expect(renewRes.status).toBe(200);
    expect(await renewRes.json()).toMatchObject({
      outcome: { result: "earned", amount: 199, decision: "existing" },
    });

    // 4. Normal auto-renew off (CANCELLATION with UNSUBSCRIBE) does NOT void commission
    const unsubRes = await ingestRevenueCatWebhook({
      ...opts,
      request: revenueCatEvent(NOW, {
        id: "evt_unsub_1",
        type: "CANCELLATION",
        cancel_reason: "UNSUBSCRIBE",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_1",
        transaction_id: "txn_rc_001",
        original_transaction_id: "orig_rc_001",
      }),
    });
    expect(unsubRes.status).toBe(200);
    expect(await unsubRes.json()).toMatchObject({
      outcome: { result: "ignored" },
    });

    // 5. Refund CANCELLATION (CUSTOMER_SUPPORT) voids pending entry 1
    const refundRes = await ingestRevenueCatWebhook({
      ...opts,
      request: revenueCatEvent(NOW, {
        id: "evt_refund_1",
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_1",
        transaction_id: "txn_rc_001",
        original_transaction_id: "orig_rc_001",
        currency: "USD",
        price_in_purchased_currency: -9.99,
      }),
    });
    expect(refundRes.status).toBe(200);
    expect(await refundRes.json()).toMatchObject({
      outcome: { result: "voided", referralId: entry1!.referralId },
    });
    const [voidedEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, entry1!.id));
    expect(voidedEntry?.state).toBe("void");
    expect(voidedEntry?.voidReason).toBe("revenuecat_refund");

    // 6. After hold period approval, refund respects Q4 freeze
    const afterHold = new Date(now.getTime() + 15 * 86_400_000);
    await approveDue(db, afterHold);
    const lateRefundRes = await ingestRevenueCatWebhook({
      ...opts,
      now: () => afterHold,
      request: revenueCatEvent(NOW, {
        id: "evt_refund_2",
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_1",
        transaction_id: "txn_rc_002",
        original_transaction_id: "orig_rc_001",
        currency: "USD",
        price_in_purchased_currency: -9.99,
      }),
    });
    expect(lateRefundRes.status).toBe(200);
    // The skipped (Q4) outcome still names the referral, so event queries by referral find it.
    expect(await lateRefundRes.json()).toMatchObject({
      outcome: {
        result: "skipped",
        reason: "frozen_after_approval",
        referralId: entry1!.referralId,
      },
    });

    // 7. EXPIRATION marks referral ended
    const expRes = await ingestRevenueCatWebhook({
      ...opts,
      now: () => afterHold,
      request: revenueCatEvent(NOW, {
        id: "evt_exp_1",
        type: "EXPIRATION",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_1",
        original_transaction_id: "orig_rc_001",
      }),
    });
    expect(expRes.status).toBe(200);
    expect(await expRes.json()).toMatchObject({ outcome: { result: "subscription_ended" } });

    const [refRow] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "rc:orig_rc_001"));
    expect(refRow?.subscriptionStatus).toBe("expired");
    expect(await listBillingEvents(db, "revenuecat")).toHaveLength(7);

    await disconnectRevenueCatConfig(db, BASE_ENV, "usr_owner");
    expect((await readRevenueCatConfig(db, BASE_ENV)).enabled).toBe(false);
  });

  it("keeps a subscription ended when its last RENEWAL arrives after EXPIRATION, and reopens it on a resubscribe", async () => {
    const { clickId } = await seedPartnerAndClick("rccarol");
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });
    const t0 = NOW;
    const minutes = (n: number) => t0.getTime() + n * 60_000;
    const opts = { db, env: BASE_ENV, jobs, now: () => new Date(minutes(30)) };
    const send = async (event: Record<string, unknown>) => {
      const res = await ingestRevenueCatWebhook({
        ...opts,
        request: revenueCatEvent(NOW, {
          environment: "SANDBOX",
          store: "TEST_STORE",
          app_user_id: "user_rc_late",
          original_app_user_id: "user_rc_late",
          original_transaction_id: "orig_rc_late",
          product_id: "murmur_pro_monthly",
          currency: "USD",
          price_in_purchased_currency: 9.99,
          ...event,
        }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
    };
    const status = async () =>
      (await db.select().from(referrals).where(eq(referrals.customerKey, "rc:orig_rc_late")))[0];

    expect(
      await send({
        id: "evt_late_init",
        type: "INITIAL_PURCHASE",
        transaction_id: "txn_late_0",
        purchased_at_ms: minutes(0),
        subscriber_attributes: { betterrewards_referral: { value: clickId } },
      }),
    ).toMatchObject({ result: "earned" });
    // Test Store order: the last period's EXPIRATION is delivered before its RENEWAL.
    expect(
      await send({
        id: "evt_late_exp",
        type: "EXPIRATION",
        transaction_id: "txn_late_1",
        purchased_at_ms: minutes(5),
        expiration_at_ms: minutes(10),
      }),
    ).toMatchObject({ result: "subscription_ended" });
    expect((await status())?.subscriptionEndedAt?.getTime()).toBe(minutes(10));
    expect(
      await send({
        id: "evt_late_renew",
        type: "RENEWAL",
        transaction_id: "txn_late_1",
        purchased_at_ms: minutes(5),
      }),
    ).toMatchObject({ result: "earned" });
    expect((await status())?.subscriptionStatus).toBe("expired");

    // Paying again after the end is a resubscribe.
    expect(
      await send({
        id: "evt_late_again",
        type: "RENEWAL",
        transaction_id: "txn_late_2",
        purchased_at_ms: minutes(20),
      }),
    ).toMatchObject({ result: "earned" });
    expect((await status())?.subscriptionStatus).toBe("active");
    expect((await status())?.subscriptionEndedAt).toBeNull();
  });

  it("applies a refund delivered before its payment once the payment is recorded", async () => {
    const { clickId } = await seedPartnerAndClick("rcdave");
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });
    const now = NOW;
    const send = async (event: Record<string, unknown>) => {
      const res = await ingestRevenueCatWebhook({
        db,
        env: BASE_ENV,
        jobs,
        now: () => now,
        request: revenueCatEvent(NOW, {
          environment: "SANDBOX",
          store: "TEST_STORE",
          app_user_id: "user_rc_early",
          original_app_user_id: "user_rc_early",
          original_transaction_id: "orig_rc_early",
          product_id: "murmur_pro_monthly",
          currency: "USD",
          ...event,
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { duplicate: boolean; outcome?: Record<string, unknown> };
    };
    const refund = {
      id: "evt_early_refund",
      type: "CANCELLATION",
      cancel_reason: "CUSTOMER_SUPPORT",
      transaction_id: "txn_early_0",
      price_in_purchased_currency: -9.99,
    };

    expect((await send(refund)).outcome).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    expect(
      (
        await send({
          id: "evt_early_init",
          type: "INITIAL_PURCHASE",
          transaction_id: "txn_early_0",
          price_in_purchased_currency: 9.99,
          purchased_at_ms: now.getTime(),
          subscriber_attributes: { betterrewards_referral: { value: clickId } },
        })
      ).outcome,
    ).toMatchObject({
      result: "earned",
      refunded: { eventId: "rc:evt_early_refund", result: "voided" },
    });
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "rc:txn_early_0"));
    expect(earning?.state).toBe("void");
    expect(earning?.voidReason).toBe("revenuecat_refund");
    // No "commission earned" notification for a payment that is already refunded.
    expect(sentJobs).toHaveLength(0);

    expect(await send(refund)).toMatchObject({ duplicate: true });
    // The refund names one payment: the next one earns.
    expect(
      (
        await send({
          id: "evt_early_renew",
          type: "RENEWAL",
          transaction_id: "txn_early_1",
          price_in_purchased_currency: 9.99,
          purchased_at_ms: now.getTime() + 60_000,
        })
      ).outcome,
    ).toMatchObject({ result: "earned" });
    const [renewal] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "rc:txn_early_1"));
    expect(renewal?.state).toBe("pending");
  });

  it("processes a redelivered event whose first delivery failed", async () => {
    const { clickId } = await seedPartnerAndClick("rcerin");
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });
    // The first delivery was recorded, then processing threw (the webhook answered 500).
    await db.insert(billingEvents).values({
      id: "rc:evt_retry_init",
      provider: "revenuecat",
      eventType: "INITIAL_PURCHASE",
      environment: "Test Store",
      status: "failed",
      error: "connection reset",
    });
    const deliver = async () => {
      const res = await ingestRevenueCatWebhook({
        db,
        env: BASE_ENV,
        jobs,
        request: revenueCatEvent(NOW, {
          id: "evt_retry_init",
          type: "INITIAL_PURCHASE",
          environment: "SANDBOX",
          store: "TEST_STORE",
          app_user_id: "user_rc_retry",
          original_app_user_id: "user_rc_retry",
          original_transaction_id: "orig_rc_retry",
          transaction_id: "txn_retry_0",
          product_id: "murmur_pro_monthly",
          currency: "USD",
          price_in_purchased_currency: 9.99,
          subscriber_attributes: { betterrewards_referral: { value: clickId } },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { duplicate: boolean; outcome?: Record<string, unknown> };
    };

    expect(await deliver()).toMatchObject({ duplicate: false, outcome: { result: "earned" } });
    const [row] = await db
      .select()
      .from(billingEvents)
      .where(eq(billingEvents.id, "rc:evt_retry_init"));
    expect(row).toMatchObject({ status: "processed", error: null });
    // Once processed, a further delivery is a duplicate.
    expect(await deliver()).toMatchObject({ duplicate: true });
  });

  it("reverses each partial refund's share, and keeps a partial refund delivered before its payment", async () => {
    const { clickId } = await seedPartnerAndClick("rcgrace");
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });
    const now = NOW;
    const send = async (event: Record<string, unknown>) => {
      const res = await ingestRevenueCatWebhook({
        db,
        env: BASE_ENV,
        jobs,
        now: () => now,
        request: revenueCatEvent(NOW, {
          environment: "SANDBOX",
          store: "RC_BILLING",
          app_user_id: "user_rc_partial",
          original_app_user_id: "user_rc_partial",
          original_transaction_id: "orig_rc_partial",
          product_id: "murmur_pro_monthly",
          currency: "USD",
          ...event,
        }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
    };
    const refund = (id: string, transactionId: string, amount: number) =>
      send({
        id,
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        transaction_id: transactionId,
        price_in_purchased_currency: -amount,
      });
    const paymentLedger = async (paymentKey: string) => {
      const rows = await db.select().from(commissionEntries);
      const earning = rows.find((row) => row.paymentKey === paymentKey);
      return [
        earning,
        ...rows
          .filter((row) => earning && row.reversesEntryId === earning.id)
          .toSorted((a, b) => b.amount - a.amount),
      ].map((row) => `${row?.kind} ${row?.amount} ${row?.state}`);
    };

    // 20% of $9.99.
    await send({
      id: "evt_partial_init",
      type: "INITIAL_PURCHASE",
      transaction_id: "txn_partial_0",
      price_in_purchased_currency: 9.99,
      purchased_at_ms: now.getTime(),
      subscriber_attributes: { betterrewards_referral: { value: clickId } },
    });
    // $4.99 back: 99 of 199. Then $2.00: 40 more. Then the last $3.00: it is all refunded.
    expect(await refund("evt_partial_r1", "txn_partial_0", 4.99)).toMatchObject({
      result: "reversed",
      amount: -99,
    });
    expect(await refund("evt_partial_r2", "txn_partial_0", 2)).toMatchObject({
      result: "reversed",
      amount: -40,
    });
    expect(await paymentLedger("rc:txn_partial_0")).toEqual([
      "earning 199 pending",
      "reversal -40 pending",
      "reversal -99 pending",
    ]);
    expect(await refund("evt_partial_r3", "txn_partial_0", 3)).toMatchObject({ result: "voided" });
    expect(await paymentLedger("rc:txn_partial_0")).toEqual([
      "earning 199 void",
      "reversal -40 void",
      "reversal -99 void",
    ]);

    // A partial refund delivered before its payment is kept with its amount.
    expect(await refund("evt_partial_early", "txn_partial_1", 4.99)).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    expect(
      await send({
        id: "evt_partial_renew",
        type: "RENEWAL",
        transaction_id: "txn_partial_1",
        price_in_purchased_currency: 9.99,
        purchased_at_ms: now.getTime() + 60_000,
      }),
    ).toMatchObject({ result: "earned", refunded: { result: "reversed", amount: -99 } });
  });

  it("keeps a product change on the same referral, earning on the new product's price", async () => {
    const { clickId } = await seedPartnerAndClick("rcfrank");
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });
    const now = NOW;
    const send = async (event: Record<string, unknown>) => {
      const res = await ingestRevenueCatWebhook({
        db,
        env: BASE_ENV,
        jobs,
        now: () => now,
        request: revenueCatEvent(NOW, {
          environment: "SANDBOX",
          store: "APP_STORE",
          app_user_id: "user_rc_change",
          original_app_user_id: "user_rc_change",
          original_transaction_id: "orig_rc_change",
          currency: "USD",
          ...event,
        }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
    };

    expect(
      await send({
        id: "evt_change_init",
        type: "INITIAL_PURCHASE",
        transaction_id: "txn_change_0",
        product_id: "murmur_pro_monthly",
        price_in_purchased_currency: 9.99,
        purchased_at_ms: now.getTime(),
        subscriber_attributes: { betterrewards_referral: { value: clickId } },
      }),
    ).toMatchObject({ result: "earned", amount: 199, decision: "new_click" });
    // RevenueCat's notice of the change is informational: the payment comes as its own event.
    expect(
      await send({
        id: "evt_change_notice",
        type: "PRODUCT_CHANGE",
        transaction_id: "txn_change_0",
        product_id: "murmur_pro_monthly",
        new_product_id: "murmur_pro_yearly",
        price_in_purchased_currency: 9.99,
      }),
    ).toMatchObject({ result: "ignored" });
    expect(
      await send({
        id: "evt_change_paid",
        type: "RENEWAL",
        transaction_id: "txn_change_1",
        product_id: "murmur_pro_yearly",
        price_in_purchased_currency: 59.99,
        purchased_at_ms: now.getTime() + 60_000,
      }),
    ).toMatchObject({ result: "earned", amount: 1199, decision: "existing" });
    expect(await db.select().from(referrals).where(eq(referrals.clickId, clickId))).toHaveLength(1);
  });

  it("handles $0 free trial attribution, rejects bad auth (401), and ignores sandbox/Test Store in live mode", async () => {
    const { clickId } = await seedPartnerAndClick("rcbob");

    const liveEnv: RevenueCatEnv = {
      ...BASE_ENV,
      REVENUECAT_WEBHOOK_SECRET: WEBHOOK_SECRET,
      REVENUECAT_MODE: "live",
    };

    // Wrong Authorization header -> 401
    const unauthRes = await ingestRevenueCatWebhook({
      db,
      env: liveEnv,
      jobs,
      request: revenueCatEvent(NOW, { id: "evt_unauth", type: "TEST" }, "Bearer wrong_secret"),
    });
    expect(unauthRes.status).toBe(401);

    // Sandbox / Test Store purchase while in Live mode -> ignored cleanly
    const sandboxInLive = await ingestRevenueCatWebhook({
      db,
      env: liveEnv,
      jobs,
      request: revenueCatEvent(NOW, {
        id: "evt_sandbox_in_live",
        type: "INITIAL_PURCHASE",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: "user_rc_2",
        original_transaction_id: "orig_rc_sandbox",
        transaction_id: "txn_rc_sandbox",
        currency: "USD",
        price_in_purchased_currency: 19.99,
        subscriber_attributes: {
          betterrewards_referral: { value: clickId },
        },
      }),
    });
    expect(sandboxInLive.status).toBe(200);
    expect(await sandboxInLive.json()).toMatchObject({
      outcome: { result: "ignored", reason: "sandbox_event_in_live_mode" },
    });

    // Real Production $0 trial locks referral without earning, then conversion renewal earns!
    const trialRes = await ingestRevenueCatWebhook({
      db,
      env: liveEnv,
      jobs,
      request: revenueCatEvent(NOW, {
        id: "evt_trial_1",
        type: "INITIAL_PURCHASE",
        period_type: "TRIAL",
        environment: "PRODUCTION",
        store: "APP_STORE",
        app_user_id: "user_rc_prod",
        original_transaction_id: "orig_rc_prod",
        transaction_id: "txn_rc_trial",
        product_id: "murmur_pro_yearly",
        currency: "USD",
        price_in_purchased_currency: 0,
        subscriber_attributes: {
          betterrewards_referral: { value: clickId },
        },
      }),
    });
    expect(trialRes.status).toBe(200);
    expect(await trialRes.json()).toMatchObject({
      outcome: { result: "skipped", reason: "nothing_paid", periodType: "TRIAL" },
    });

    const paidConversionRes = await ingestRevenueCatWebhook({
      db,
      env: liveEnv,
      jobs,
      request: revenueCatEvent(NOW, {
        id: "evt_conv_1",
        type: "RENEWAL",
        period_type: "NORMAL",
        environment: "PRODUCTION",
        store: "APP_STORE",
        app_user_id: "user_rc_prod",
        original_transaction_id: "orig_rc_prod",
        transaction_id: "txn_rc_paid_1",
        product_id: "murmur_pro_yearly",
        currency: "USD",
        price_in_purchased_currency: 59.99,
        // RevenueCat's estimates: the tax is left out of the commission, the store's fee is not.
        tax_percentage: 0.1,
        commission_percentage: 0.15,
      }),
    });
    expect(paidConversionRes.status).toBe(200);
    expect(await paidConversionRes.json()).toMatchObject({
      // 20% of $59.99 less 10% tax ($6.00)
      outcome: { result: "earned", amount: 1079, currency: "usd", decision: "existing" },
    });
  });

  it("applies multiple out-of-order partial refunds before payment, supports APP_STORE REFUND_REVERSED, and handles first_payment after voided first purchase", async () => {
    const { clickId } = await seedPartnerAndClick("rcedge");
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });

    const t0 = new Date("2026-07-01T00:00:00Z");
    const min = (m: number) => t0.getTime() + m * 60_000;
    const send = async (event: Record<string, unknown>) => {
      const res = await ingestRevenueCatWebhook({
        db,
        env: BASE_ENV,
        jobs,
        now: () => t0,
        request: revenueCatEvent(NOW, {
          environment: "SANDBOX",
          store: "APP_STORE",
          app_user_id: "user_rc_edge",
          original_app_user_id: "user_rc_edge",
          original_transaction_id: "orig_rc_edge",
          product_id: "murmur_pro_monthly",
          currency: "USD",
          ...event,
        }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
    };

    // 1. TWO partial refunds arrive BEFORE the payment
    expect(
      await send({
        id: "evt_multi_r1",
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        transaction_id: "txn_multi_0",
        price_in_purchased_currency: -4.99,
      }),
    ).toMatchObject({ result: "skipped", reason: "no_earning_for_payment" });
    expect(
      await send({
        id: "evt_multi_r2",
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        transaction_id: "txn_multi_0",
        price_in_purchased_currency: -2.0,
      }),
    ).toMatchObject({ result: "skipped", reason: "no_earning_for_payment" });

    // Payment arrives -> BOTH partial refunds are applied (-99 and -40)!
    expect(
      await send({
        id: "evt_multi_init",
        type: "INITIAL_PURCHASE",
        transaction_id: "txn_multi_0",
        price_in_purchased_currency: 9.99,
        purchased_at_ms: min(0),
        expiration_at_ms: min(10),
        subscriber_attributes: { betterrewards_referral: { value: clickId } },
      }),
    ).toMatchObject({ result: "earned", amount: 199 });

    const [multiEarning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "rc:txn_multi_0"));
    const multiReversals = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, multiEarning!.id));
    expect(multiReversals.map((r) => r.amount).toSorted((a, b) => a - b)).toEqual([-99, -40]);

    // 2. APP_STORE full refund creates a reversible reversal, and REFUND_REVERSED restores it
    expect(
      await send({
        id: "evt_app_r1",
        type: "RENEWAL",
        transaction_id: "txn_app_rev",
        price_in_purchased_currency: 10.0,
        purchased_at_ms: min(10),
        expiration_at_ms: min(20),
      }),
    ).toMatchObject({ result: "earned", amount: 200 });
    expect(
      await send({
        id: "evt_app_refund",
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        transaction_id: "txn_app_rev",
        price_in_purchased_currency: -10.0,
      }),
    ).toMatchObject({ result: "reversed", amount: -200 });
    expect(
      await send({
        id: "evt_app_refund_reversed",
        type: "REFUND_REVERSED",
        transaction_id: "txn_app_rev",
      }),
    ).toMatchObject({ result: "restored" });

    // 3. first_payment program: if first payment is voided by a full refund, next payment still earns
    const firstProgramId = await createProgramForTest(db, {
      name: "First Payment RC",
      destinationUrl: "https://murmur.app/",
      duration: { kind: "first_payment" },
      holdDays: 14,
      attributionWindowDays: 90,
      webProductIds: [],
    });
    const fpPartnerId = await createPartnerForTest(db, firstProgramId, {
      name: "FPRefund",
      email: "fprefund@example.com",
    });
    const fpCode = await findActiveCode(db, "fprefund");
    const fpClickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: fpCode!,
        source: "snippet",
        landingUrl: "https://murmur.app/?via=fprefund",
        userAgent: "Murmur/1.0",
        occurredAt: NOW,
      },
    );
    expect(fpPartnerId).toBeTruthy();

    const sendFp = async (event: Record<string, unknown>) => {
      const res = await ingestRevenueCatWebhook({
        db,
        env: BASE_ENV,
        jobs,
        now: () => t0,
        request: revenueCatEvent(NOW, {
          environment: "SANDBOX",
          store: "RC_BILLING",
          app_user_id: "user_rc_fp",
          original_app_user_id: "user_rc_fp",
          original_transaction_id: "orig_rc_fp",
          product_id: "murmur_pro_monthly",
          currency: "USD",
          ...event,
        }),
      });
      return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
    };

    expect(
      await sendFp({
        id: "evt_fp_1",
        type: "INITIAL_PURCHASE",
        transaction_id: "txn_fp_1",
        price_in_purchased_currency: 10.0,
        purchased_at_ms: min(0),
        subscriber_attributes: { betterrewards_referral: { value: fpClickId } },
      }),
    ).toMatchObject({ result: "earned", amount: 200 });
    expect(
      await sendFp({
        id: "evt_fp_void",
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        transaction_id: "txn_fp_1",
        price_in_purchased_currency: -10.0,
      }),
    ).toMatchObject({ result: "voided" });
    expect(
      await sendFp({
        id: "evt_fp_2",
        type: "RENEWAL",
        transaction_id: "txn_fp_2",
        price_in_purchased_currency: 10.0,
        purchased_at_ms: min(10),
      }),
    ).toMatchObject({ result: "earned", amount: 200 });
    // And a third payment after a non-void earning is skipped by first_payment_only
    expect(
      await sendFp({
        id: "evt_fp_3",
        type: "RENEWAL",
        transaction_id: "txn_fp_3",
        price_in_purchased_currency: 10.0,
        purchased_at_ms: min(20),
      }),
    ).toMatchObject({ result: "skipped", reason: "first_payment_only" });

    // Oversize webhook returns 413
    const tooBig = await ingestRevenueCatWebhook({
      db,
      env: BASE_ENV,
      jobs,
      request: new Request("https://rewards.example.com/api/webhooks/billing/revenuecat", {
        method: "POST",
        headers: { authorization: `Bearer ${WEBHOOK_SECRET}` },
        body: "x".repeat(1024 * 1024 + 1),
      }),
    });
    expect(tooBig.status).toBe(413);
  });

  it("proves the mobile install check from a Sandbox purchase by the owner's own app user id", async () => {
    await saveRevenueCatConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      webhookSecret: WEBHOOK_SECRET,
      actorUserId: "usr_owner",
    });
    await db.update(settings).set({ attributionVerifiedAt: null, installCheckBinding: null });
    const testClick = installCheckClickId(AUTH_SECRET);
    await identifyAccount(db, {
      platform: "android",
      externalAccountId: "owner-test-device",
      clickId: testClick,
      env: { AUTH_SECRET },
      now: NOW,
    });

    const res = await ingestRevenueCatWebhook({
      db,
      env: BASE_ENV,
      jobs,
      now: () => at(NOW, 120_000),
      request: revenueCatEvent(at(NOW, 60_000), {
        id: "evt_install_check",
        type: "INITIAL_PURCHASE",
        app_user_id: "owner-test-device",
        original_app_user_id: "owner-test-device",
        original_transaction_id: "orig_install_check",
        transaction_id: "txn_install_check",
      }),
    });
    expect(res.status).toBe(200);

    const [row] = await db.select({ verifiedAt: settings.attributionVerifiedAt }).from(settings);
    expect(row?.verifiedAt).not.toBeNull();
    expect(await ledgerOf(db, { customerKey: "rc:orig_install_check" })).toEqual([]);
  });

  describe("when the customer took the click up", () => {
    const DAY = 86_400_000;

    /** Sends one event of a Test Store subscription; returns the ledger's outcome. */
    async function subscription(name: string) {
      await saveRevenueCatConfig(db, BASE_ENV, {
        enabled: true,
        mode: "sandbox",
        webhookSecret: WEBHOOK_SECRET,
        actorUserId: "usr_owner",
      });
      const send = async (event: Record<string, unknown>) => {
        const res = await ingestRevenueCatWebhook({
          db,
          env: BASE_ENV,
          jobs,
          now: () => at(NOW, 400 * DAY),
          request: revenueCatEvent(NOW, {
            app_user_id: `user_${name}`,
            original_app_user_id: `user_${name}`,
            original_transaction_id: `orig_${name}`,
            ...event,
          }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as { outcome: Record<string, unknown> }).outcome;
      };
      return { send, referral: referralAttribute, customerKey: `rc:orig_${name}` };
    }

    it("does not hand an organic subscriber's renewals to a partner whose link they open later", async () => {
      const { clickId } = await seedPartnerAndClick("rclatelink");
      const { send, referral, customerKey } = await subscription("organic_later_link");

      expect(
        await send({ id: "evt_oll_1", type: "INITIAL_PURCHASE", transaction_id: "t_oll_1" }),
      ).toMatchObject({ result: "unattributed" });
      expect(
        await send({
          id: "evt_oll_2",
          type: "RENEWAL",
          transaction_id: "t_oll_2",
          purchased_at_ms: at(NOW, 30 * DAY).getTime(),
          subscriber_attributes: referral(clickId, at(NOW, 10 * DAY)),
        }),
      ).toMatchObject({ result: "unattributed" });
      expect(await ledgerOf(db, { customerKey })).toEqual([]);
    });

    it("does not let a user id bound during the subscription take over its renewals", async () => {
      const { clickId } = await seedPartnerAndClick("rclatebind");
      const { send, customerKey } = await subscription("organic_later_bind");

      await send({ id: "evt_olb_1", type: "INITIAL_PURCHASE", transaction_id: "t_olb_1" });
      await db.insert(mobileAttributionTokens).values({
        platform: "ios",
        externalAccountId: "user_organic_later_bind",
        clickId,
        updatedAt: at(NOW, 10 * DAY),
      });
      expect(
        await send({
          id: "evt_olb_2",
          type: "RENEWAL",
          transaction_id: "t_olb_2",
          purchased_at_ms: at(NOW, 30 * DAY).getTime(),
        }),
      ).toMatchObject({ result: "unattributed" });
      expect(await ledgerOf(db, { customerKey })).toEqual([]);
    });

    it("credits a renewal whose attribute predates the subscription, though its first payment never arrived", async () => {
      const { partnerId, clickId } = await seedPartnerAndClick("rcmissedinit");
      const { send, referral } = await subscription("missed_initial");

      expect(
        await send({
          id: "evt_mi_2",
          type: "RENEWAL",
          transaction_id: "t_mi_2",
          purchased_at_ms: at(NOW, 30 * DAY).getTime(),
          subscriber_attributes: referral(clickId, at(NOW, -60_000)),
        }),
      ).toMatchObject({ result: "earned" });
      expect(await ledgerOf(db, { partnerId })).toHaveLength(1);
    });

    it("credits a lapsed subscriber who comes back through a partner's link", async () => {
      const { partnerId, clickId } = await seedPartnerAndClick("rcwinback");
      const { send, referral } = await subscription("win_back");

      await send({ id: "evt_wb_1", type: "INITIAL_PURCHASE", transaction_id: "t_wb_1" });
      await send({
        id: "evt_wb_2",
        type: "EXPIRATION",
        transaction_id: "t_wb_1",
        expiration_at_ms: at(NOW, 30 * DAY).getTime(),
      });
      // RevenueCat reports a resubscribe as a RENEWAL of the same subscription.
      expect(
        await send({
          id: "evt_wb_3",
          type: "RENEWAL",
          transaction_id: "t_wb_3",
          purchased_at_ms: at(NOW, 45 * DAY).getTime(),
          subscriber_attributes: referral(clickId, at(NOW, 40 * DAY)),
        }),
      ).toMatchObject({ result: "earned" });
      expect(await ledgerOf(db, { partnerId })).toHaveLength(1);
    });

    it("credits the click taken up last before buying: a newer user id binding beats a stale attribute", async () => {
      const stale = await seedPartnerAndClick("rcstaleattr");
      const fresh = await seedPartnerAndClick("rcfreshbind");
      const { send, referral } = await subscription("binding_beats_attribute");
      await db.insert(mobileAttributionTokens).values({
        platform: "ios",
        externalAccountId: "user_binding_beats_attribute",
        clickId: fresh.clickId,
        updatedAt: at(NOW, -1 * DAY),
      });

      expect(
        await send({
          id: "evt_bba_1",
          type: "INITIAL_PURCHASE",
          transaction_id: "t_bba_1",
          subscriber_attributes: referral(stale.clickId, at(NOW, -2 * DAY)),
        }),
      ).toMatchObject({ result: "earned" });
      expect(await ledgerOf(db, { partnerId: fresh.partnerId })).toHaveLength(1);
      expect(await ledgerOf(db, { partnerId: stale.partnerId })).toEqual([]);
    });
  });
});
