import { CLICK_ENV } from "../helpers/clicks";
import type { ProgramInput } from "~/server/services/programs";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PADDLE_REQUIRED_EVENTS } from "@betterrewards/paddle";
import { createPaddleClient } from "~/server/billing/providers/paddle/client";
import { paddleConnector } from "~/server/billing/providers/paddle/connector";
import { paddleCredentials } from "~/server/billing/providers/paddle/config";
import type { PaddleEnv } from "~/server/billing/providers/paddle/env";
import { ingestPaddleWebhook } from "~/server/billing/providers/paddle/process";
import { createPaddlePromotionCodes } from "~/server/billing/providers/paddle/promotion-codes";
import {
  importPaddleCatalogFromCredentials,
  savePaddleConfig,
  testPaddleConnection,
} from "~/server/billing/providers/paddle/setup";
import { decodeCouponTemplate } from "~/server/billing/web/coupons";
import { promotionCodePartner } from "~/server/billing/web/attribution";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  billingEvents,
  billingProviderConfigs,
  commissionEntries,
  commissionEntryItems,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveEntryNow } from "~/server/services/ledger";
import { isCodeAvailable } from "~/server/services/codes";
import { installCheckClickId } from "~/server/services/install";
import { mapPromotionCode } from "~/server/services/partners";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf } from "../helpers/ledger";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import {
  createFakePaddleApi,
  PADDLE_TEST_API_KEY,
  PADDLE_TEST_WEBHOOK_SECRET,
  PADDLE_WRONG_API_KEY,
  paddleAdjustmentFixture,
  paddleEvent,
  paddleSignatureHeaders,
  paddleSubscriptionFixture,
  paddleTransactionFixture,
  paddleWebhookRequest,
  type PaddleLineFixture,
} from "../fixtures/paddle";

const AUTH_SECRET = "p".repeat(32);
const NOW = new Date("2026-06-10T08:00:00.000Z");
const APP_URL = "https://rewards.example.com";
const JOBS: JobSender = { send: async () => "job" };
const WEBHOOK_ENV: PaddleEnv = {
  AUTH_SECRET,
  PADDLE_API_KEY: undefined,
  PADDLE_WEBHOOK_SECRET: PADDLE_TEST_WEBHOOK_SECRET,
};
const API_ENV: PaddleEnv = {
  AUTH_SECRET,
  PADDLE_API_KEY: PADDLE_TEST_API_KEY,
  PADDLE_WEBHOOK_SECRET: PADDLE_TEST_WEBHOOK_SECRET,
};
const DAY = 24 * 60 * 60 * 1000;
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
const addMonths = (base: Date, months: number) =>
  new Date(
    Date.UTC(
      base.getUTCFullYear(),
      base.getUTCMonth() + months,
      base.getUTCDate(),
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
    ),
  );

const formatted = (rows: Awaited<ReturnType<typeof ledgerOf>>) =>
  rows.map(
    (row) => `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`,
  );
const sorted = (values: string[]) => values.toSorted();

function transactionEvent(input: Parameters<typeof paddleTransactionFixture>[0], occurredAt = NOW) {
  return paddleEvent(
    "transaction.completed",
    paddleTransactionFixture({ ...input, createdAt: occurredAt }),
    occurredAt,
  );
}

function paymentEvent(input: {
  transactionId: string;
  customerId: string;
  subscriptionId?: string | null;
  origin?: string;
  lines?: readonly PaddleLineFixture[];
  customData?: Record<string, unknown> | null;
  discountId?: string | null;
  currencyCode?: string;
  occurredAt?: Date;
  billingPeriod?: { starts_at: string; ends_at: string } | null;
}) {
  return transactionEvent(
    {
      id: input.transactionId,
      customerId: input.customerId,
      subscriptionId: input.subscriptionId,
      origin: input.origin,
      lines: input.lines ?? [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
      customData: input.customData,
      discountId: input.discountId,
      currencyCode: input.currencyCode,
      billingPeriod: input.billingPeriod,
    },
    input.occurredAt ?? NOW,
  );
}

function adjustmentEvent(
  eventType: "adjustment.created" | "adjustment.updated",
  input: Parameters<typeof paddleAdjustmentFixture>[0],
  occurredAt = NOW,
) {
  return paddleEvent(eventType, paddleAdjustmentFixture({ ...input, createdAt: NOW }), occurredAt);
}

type SendOptions = {
  env?: PaddleEnv;
  fetch?: typeof fetch;
  now?: Date;
  secret?: string;
  timestamp?: number;
  maxBytes?: number;
};

describe("Paddle billing end-to-end", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let sequence = 0;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  afterAll(async () => {
    await drop?.();
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  async function send(event: unknown, options: SendOptions = {}): Promise<Response> {
    const now = options.now ?? NOW;
    return ingestPaddleWebhook({
      request: paddleWebhookRequest({
        body: event as Record<string, unknown>,
        secret: options.secret ?? PADDLE_TEST_WEBHOOK_SECRET,
        timestamp: options.timestamp,
        now,
      }),
      db,
      env: options.env ?? WEBHOOK_ENV,
      jobs: JOBS,
      now: () => now,
      fetch: options.fetch,
      maxBytes: options.maxBytes,
    });
  }

  async function sendOk(
    event: unknown,
    options: SendOptions = {},
  ): Promise<{ received: boolean; duplicate: boolean; outcomes: Record<string, unknown>[] }> {
    const response = await send(event, options);
    const text = await response.text();
    if (response.status !== 200)
      throw new Error(`Paddle webhook answered ${response.status}: ${text}`);
    expect(response.status).toBe(200);
    return JSON.parse(text) as {
      received: boolean;
      duplicate: boolean;
      outcomes: Record<string, unknown>[];
    };
  }

  async function ledgerFor(customerId: string): Promise<string[]> {
    return sorted(formatted(await ledgerOf(db, { customerKey: `paddle:${customerId}` })));
  }

  async function ledgerForPartner(partnerId: string): Promise<string[]> {
    return sorted(formatted(await ledgerOf(db, { partnerId })));
  }

  async function seedPartner(
    options: {
      program?: Partial<ProgramInput>;
      partner?: { name?: string; email?: string };
      clickAt?: Date;
    } = {},
  ) {
    sequence += 1;
    const n = sequence;
    const programId = await createProgramForTest(db, {
      name: `Paddle Program ${n}`,
      destinationUrl: "https://saas.example.com/",
      rate: { type: "percent", bps: 2000 },
      duration: { kind: "lifetime" },
      holdDays: 30,
      attributionWindowDays: 30,
      webProductIds: [],
      ...options.program,
    });
    const partnerId = await createPartnerForTest(db, programId, {
      name: options.partner?.name ?? `Paddle Partner ${n}`,
      email: options.partner?.email ?? `paddle-partner-${n}@example.com`,
    });
    const [codeRow] = await db
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    if (!codeRow) throw new Error("partner has no referral code");
    const active = await findActiveCode(db, codeRow.code, options.clickAt ?? NOW);
    if (!active) throw new Error("referral code is not active");
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: active,
        source: "snippet",
        landingUrl: `https://saas.example.com/?via=${codeRow.code}`,
        userAgent: "Mozilla/5.0",
        occurredAt: options.clickAt ?? at(NOW, -60_000),
      },
    );
    return { programId, partnerId, code: codeRow.code, clickId };
  }

  it("1. attributes a one-time payment to the checkout's click", async () => {
    const { partnerId, clickId } = await seedPartner();
    const event = paymentEvent({
      transactionId: "txn_click_one_time_1",
      customerId: "ctm_click_one_time_1",
      customData: { betterrewards_referral: clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
    });
    // Through the shared helper and the registered connector webhook handler.
    const { postWebBillingWebhook } = await import("../helpers/web-billing");
    const response = await postWebBillingWebhook({
      provider: "paddle",
      body: event,
      secret: PADDLE_TEST_WEBHOOK_SECRET,
      db,
      env: WEBHOOK_ENV,
      jobs: JOBS,
      signer: ({ body, secret, timestamp }) => paddleSignatureHeaders({ body, secret, timestamp }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: true });
    expect(await ledgerFor("ctm_click_one_time_1")).toEqual(["earning 1000 pending"]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_click_one_time_1"));
    expect(referral).toMatchObject({
      partnerId,
      source: "click",
      clickId,
      subscriptionStatus: null,
    });
  });

  it("2. attributes a subscription's first payment to the click and keeps renewing without a click", async () => {
    const { partnerId, clickId } = await seedPartner();
    const first = paymentEvent({
      transactionId: "txn_sub_first_1",
      customerId: "ctm_sub_1",
      subscriptionId: "sub_renew_1",
      origin: "web",
      customData: { betterrewards_referral: clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
      occurredAt: NOW,
    });
    expect((await sendOk(first)).outcomes[0]).toMatchObject({ result: "earned", amount: 2000 });
    const renewal = paymentEvent({
      transactionId: "txn_sub_renewal_1",
      customerId: "ctm_sub_1",
      subscriptionId: "sub_renew_1",
      origin: "subscription_recurring",
      customData: null,
      lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
      occurredAt: addMonths(NOW, 1),
    });
    expect((await sendOk(renewal)).outcomes[0]).toMatchObject({ result: "earned", amount: 2000 });
    expect(await ledgerFor("ctm_sub_1")).toEqual(["earning 2000 pending", "earning 2000 pending"]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_sub_1"));
    expect(referral).toMatchObject({ partnerId, source: "click", clickId });
  });

  it("3. attributes by promotion code and lets the code beat a different click", async () => {
    const clickSide = await seedPartner();
    const codeSide = await seedPartner();
    await db.insert(promotionCodes).values({
      id: "prc_paddle_code_1",
      partnerId: codeSide.partnerId,
      programId: codeSide.programId,
      code: "PADDLE20",
      externalId: "dsc_paddle_code_1",
      couponId: "brc1_dummy_coupon",
      origin: "mapped",
      active: true,
    });
    const event = paymentEvent({
      transactionId: "txn_promo_1",
      customerId: "ctm_promo_1",
      customData: { betterrewards_referral: clickSide.clickId },
      discountId: "dsc_paddle_code_1",
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
    });
    expect((await sendOk(event)).outcomes[0]).toMatchObject({ result: "earned", amount: 1000 });
    expect(await ledgerForPartner(codeSide.partnerId)).toEqual(["earning 1000 pending"]);
    expect(await ledgerForPartner(clickSide.partnerId)).toEqual([]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_promo_1"));
    expect(referral).toMatchObject({ partnerId: codeSide.partnerId, source: "promotion_code" });
  });

  it("4. blocks a partner buying through their own email", async () => {
    const api = createFakePaddleApi({
      customers: { ctm_self_1: { email: "self-partner@example.com" } },
    });
    const { partnerId, clickId } = await seedPartner({
      partner: { name: "Self Partner", email: "self-partner@example.com" },
    });
    const event = paymentEvent({
      transactionId: "txn_self_1",
      customerId: "ctm_self_1",
      customData: { betterrewards_referral: clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
    });
    const body = await sendOk(event, { env: API_ENV, fetch: api.fetch });
    expect(body.outcomes[0]).toMatchObject({ result: "unattributed", reason: "self_referral" });
    expect(await ledgerForPartner(partnerId)).toEqual([]);
    expect(await db.$count(referrals, eq(referrals.customerKey, "paddle:ctm_self_1"))).toBe(0);
    const blocked = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(eq(auditEvents.type, "referral.self_blocked"));
    expect(blocked).toHaveLength(1);
    expect(api.requests.some((request) => request.path === "/customers/ctm_self_1")).toBe(true);
  });

  it("5. applies first-payment-only, fixed-month and lifetime durations on renewals", async () => {
    const cases: {
      duration: ProgramInput["duration"];
      expected: number[];
      lastOutcome: Record<string, unknown>;
    }[] = [
      {
        duration: { kind: "first_payment" },
        expected: [1000],
        lastOutcome: { result: "skipped", reason: "first_payment_only" },
      },
      {
        duration: { kind: "fixed_months", months: 2 },
        expected: [1000, 1000],
        lastOutcome: { result: "skipped", reason: "fixed_duration_elapsed" },
      },
      {
        duration: { kind: "lifetime" },
        expected: [1000, 1000, 1000],
        lastOutcome: { result: "earned", amount: 1000 },
      },
    ];
    for (const [index, scenario] of cases.entries()) {
      const { partnerId, clickId } = await seedPartner({
        program: {
          name: `Paddle Duration ${index}`,
          rate: { type: "percent", bps: 1000 },
          duration: scenario.duration,
        },
      });
      const customerId = `ctm_duration_${index}`;
      const subscriptionId = `sub_duration_${index}`;
      let lastBody: { outcomes: Record<string, unknown>[] } | null = null;
      for (let payment = 0; payment < 3; payment += 1) {
        const occurredAt = addMonths(NOW, payment);
        const event = paymentEvent({
          transactionId: `txn_duration_${index}_${payment}`,
          customerId,
          subscriptionId,
          origin: payment === 0 ? "web" : "subscription_recurring",
          customData: payment === 0 ? { betterrewards_referral: clickId } : null,
          lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
          occurredAt,
        });
        lastBody = await sendOk(event, { now: occurredAt });
      }
      const expected = scenario.expected.map((amount) => `earning ${amount} pending`);
      expect(await ledgerForPartner(partnerId), `duration case ${index}`).toEqual(sorted(expected));
      expect(lastBody?.outcomes[0]).toMatchObject(scenario.lastOutcome);
    }
  });

  it("6. a zero-value trial payment locks the referral and earns nothing; the first paid payment earns", async () => {
    const { partnerId, clickId } = await seedPartner({
      program: { duration: { kind: "first_payment" } },
    });
    const trial = paymentEvent({
      transactionId: "txn_trial_zero",
      customerId: "ctm_trial_1",
      subscriptionId: "sub_trial_1",
      origin: "web",
      customData: { betterrewards_referral: clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 0, tax: 0 }],
    });
    const trialBody = await sendOk(trial);
    expect(trialBody.outcomes[0]).toMatchObject({ result: "skipped", reason: "nothing_paid" });
    expect(await ledgerFor("ctm_trial_1")).toEqual([]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_trial_1"));
    expect(referral).toMatchObject({ partnerId, source: "click", clickId });
    const paid = paymentEvent({
      transactionId: "txn_trial_paid",
      customerId: "ctm_trial_1",
      subscriptionId: "sub_trial_1",
      origin: "subscription_recurring",
      customData: null,
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
      occurredAt: addMonths(NOW, 1),
    });
    expect((await sendOk(paid, { now: addMonths(NOW, 1) })).outcomes[0]).toMatchObject({
      result: "earned",
      amount: 1000,
    });
    expect(await ledgerFor("ctm_trial_1")).toEqual(["earning 1000 pending"]);
  });

  it("7. a subscription change keeps the referral and earns on the prorated charge actually taken", async () => {
    const { partnerId, clickId } = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_upgrade_initial",
        customerId: "ctm_upgrade_1",
        subscriptionId: "sub_upgrade_1",
        origin: "web",
        customData: { betterrewards_referral: clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
      }),
    );
    const changed = paddleEvent(
      "subscription.updated",
      paddleSubscriptionFixture({
        id: "sub_upgrade_1",
        customerId: "ctm_upgrade_1",
        status: "active",
        items: [{ productId: "pro_fixture_b", priceId: "pri_fixture_b_month" }],
        customData: { betterrewards_referral: clickId },
        currentPeriodEndsAt: addMonths(NOW, 1),
      }),
      at(NOW, DAY),
    );
    const changedBody = await sendOk(changed, { now: at(NOW, DAY) });
    expect(changedBody.outcomes[0]).toMatchObject({ result: "product_changed" });
    const prorated = paymentEvent({
      transactionId: "txn_upgrade_proration",
      customerId: "ctm_upgrade_1",
      subscriptionId: "sub_upgrade_1",
      origin: "subscription_update",
      customData: null,
      lines: [{ productId: "pro_fixture_b", subtotal: 2000, discount: 500, tax: 150 }],
      occurredAt: at(NOW, DAY),
    });
    expect((await sendOk(prorated, { now: at(NOW, DAY) })).outcomes[0]).toMatchObject({
      result: "earned",
      amount: 300,
    });
    expect(await ledgerFor("ctm_upgrade_1")).toEqual([
      "earning 1000 pending",
      "earning 300 pending",
    ]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_upgrade_1"));
    expect(referral).toMatchObject({ partnerId, clickId, subscriptionStatus: "active" });
  });

  it("8. a full refund reverses before approval and changes nothing after approval (Q4)", async () => {
    const before = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_refund_before",
        customerId: "ctm_refund_before",
        customData: { betterrewards_referral: before.clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
      }),
    );
    const pending = adjustmentEvent("adjustment.created", {
      id: "adj_refund_before_1",
      action: "refund",
      status: "pending_approval",
      transactionId: "txn_refund_before",
      subtotal: 5000,
    });
    expect((await sendOk(pending)).outcomes[0]).toMatchObject({ result: "ignored" });
    expect(await ledgerFor("ctm_refund_before")).toEqual(["earning 1000 pending"]);
    const approved = adjustmentEvent("adjustment.updated", {
      id: "adj_refund_before_1",
      action: "refund",
      status: "approved",
      transactionId: "txn_refund_before",
      subtotal: 5000,
    });
    expect((await sendOk(approved)).outcomes[0]).toMatchObject({ result: "voided" });
    expect(await ledgerFor("ctm_refund_before")).toEqual(["earning 1000 void refund"]);

    const after = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_refund_after",
        customerId: "ctm_refund_after",
        customData: { betterrewards_referral: after.clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
      }),
    );
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          eq(commissionEntries.paymentKey, "paddle:txn_refund_after"),
        ),
      );
    if (!earning) throw new Error("no earning recorded");
    await approveEntryNow(db, earning.id, "usr_owner");
    expect(await ledgerFor("ctm_refund_after")).toEqual(["earning 1000 approved"]);
    const afterRefund = adjustmentEvent("adjustment.created", {
      id: "adj_refund_after_1",
      action: "refund",
      status: "approved",
      transactionId: "txn_refund_after",
      subtotal: 5000,
    });
    expect((await sendOk(afterRefund)).outcomes[0]).toMatchObject({
      result: "skipped",
      reason: "frozen_after_approval",
    });
    expect(await ledgerFor("ctm_refund_after")).toEqual(["earning 1000 approved"]);
  });

  it("9. partial refunds reverse their share and two partial refunds add up", async () => {
    const { clickId } = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_partial_1",
        customerId: "ctm_partial_1",
        customData: { betterrewards_referral: clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
      }),
    );
    expect(
      (
        await sendOk(
          adjustmentEvent("adjustment.created", {
            id: "adj_partial_1",
            action: "refund",
            status: "approved",
            transactionId: "txn_partial_1",
            subtotal: 2500,
          }),
        )
      ).outcomes[0],
    ).toMatchObject({ result: "reversed", amount: -500 });
    expect(
      (
        await sendOk(
          adjustmentEvent("adjustment.created", {
            id: "adj_partial_2",
            action: "refund",
            status: "approved",
            transactionId: "txn_partial_1",
            subtotal: 2500,
          }),
        )
      ).outcomes[0],
    ).toMatchObject({ result: "reversed", amount: -500 });
    expect(await ledgerFor("ctm_partial_1")).toEqual([
      "earning 2000 pending",
      "reversal -500 pending",
      "reversal -500 pending",
    ]);
  });

  it("10. a refund delivered before its payment is applied once the payment arrives", async () => {
    const { clickId } = await seedPartner();
    const early = adjustmentEvent("adjustment.created", {
      id: "adj_early_refund_1",
      action: "refund",
      status: "approved",
      transactionId: "txn_early_payment_1",
      subtotal: 2500,
    });
    expect((await sendOk(early)).outcomes[0]).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    const [stored] = await db
      .select()
      .from(billingEvents)
      .where(eq(billingEvents.transactionId, "adj_early_refund_1"));
    expect(stored).toMatchObject({
      refundedPaymentKey: "paddle:txn_early_payment_1",
      refundAmountMinor: 2500,
    });
    const paid = await sendOk(
      paymentEvent({
        transactionId: "txn_early_payment_1",
        customerId: "ctm_early_1",
        customData: { betterrewards_referral: clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
      }),
    );
    expect(paid.outcomes[0]).toMatchObject({
      result: "earned",
      amount: 2000,
      refunded: { result: "reversed", amount: -500 },
    });
    expect(await ledgerFor("ctm_early_1")).toEqual([
      "earning 2000 pending",
      "reversal -500 pending",
    ]);
  });

  it("11. a dispute reverses reversibly, a won dispute restores only its share, and a lost one stays", async () => {
    const { clickId } = await seedPartner();
    for (const customerId of ["ctm_dispute_a", "ctm_dispute_b"]) {
      await sendOk(
        paymentEvent({
          transactionId: `txn_${customerId}`,
          customerId,
          customData: { betterrewards_referral: clickId },
          lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
        }),
      );
    }
    await sendOk(
      adjustmentEvent("adjustment.created", {
        id: "adj_dispute_a_refund",
        action: "refund",
        status: "approved",
        transactionId: "txn_ctm_dispute_a",
        subtotal: 2500,
      }),
    );
    expect(
      (
        await sendOk(
          adjustmentEvent("adjustment.created", {
            id: "adj_dispute_a_cb",
            action: "chargeback",
            status: "approved",
            transactionId: "txn_ctm_dispute_a",
            subtotal: 5000,
          }),
        )
      ).outcomes[0],
    ).toMatchObject({ result: "reversed", amount: -1000 });
    expect(
      (
        await sendOk(
          adjustmentEvent("adjustment.created", {
            id: "adj_dispute_a_reverse",
            action: "chargeback_reverse",
            status: "approved",
            transactionId: "txn_ctm_dispute_a",
            subtotal: 5000,
          }),
        )
      ).outcomes[0],
    ).toMatchObject({ result: "restored" });
    expect(await ledgerFor("ctm_dispute_a")).toEqual([
      "earning 2000 pending",
      "reversal -1000 void refund_reversed",
      "reversal -500 pending",
    ]);

    expect(
      (
        await sendOk(
          adjustmentEvent("adjustment.created", {
            id: "adj_dispute_b_cb",
            action: "chargeback",
            status: "approved",
            transactionId: "txn_ctm_dispute_b",
            subtotal: 10000,
          }),
        )
      ).outcomes[0],
    ).toMatchObject({ result: "reversed", amount: -2000 });
    expect(await ledgerFor("ctm_dispute_b")).toEqual([
      "earning 2000 pending",
      "reversal -2000 pending",
    ]);
  });

  it("12. a rejected refund restores its reversal (Paddle cannot fail an approved refund by itself)", async () => {
    const { clickId } = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_refund_fail_1",
        customerId: "ctm_refund_fail_1",
        customData: { betterrewards_referral: clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
      }),
    );
    await sendOk(
      adjustmentEvent("adjustment.created", {
        id: "adj_refund_fail_1",
        action: "refund",
        status: "approved",
        transactionId: "txn_refund_fail_1",
        subtotal: 5000,
      }),
    );
    expect(await ledgerFor("ctm_refund_fail_1")).toEqual([
      "earning 2000 pending",
      "reversal -1000 pending",
    ]);
    const rejected = adjustmentEvent("adjustment.updated", {
      id: "adj_refund_fail_1",
      action: "refund",
      status: "rejected",
      transactionId: "txn_refund_fail_1",
      subtotal: 5000,
    });
    expect((await sendOk(rejected)).outcomes[0]).toMatchObject({ result: "restored" });
    expect(await ledgerFor("ctm_refund_fail_1")).toEqual([
      "earning 2000 pending",
      "reversal -1000 void refund_reversed",
    ]);
  });

  it("13. cancellation ends the referral and a later subscription follows the new click", async () => {
    const original = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_cancel_old",
        customerId: "ctm_cancel_1",
        subscriptionId: "sub_cancel_old",
        origin: "web",
        customData: { betterrewards_referral: original.clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
      }),
    );
    const canceledAt = at(NOW, 5 * DAY);
    const cancelEvent = paddleEvent(
      "subscription.canceled",
      paddleSubscriptionFixture({
        id: "sub_cancel_old",
        customerId: "ctm_cancel_1",
        status: "canceled",
        startedAt: NOW,
        canceledAt,
      }),
      canceledAt,
    );
    expect((await sendOk(cancelEvent, { now: canceledAt })).outcomes[0]).toMatchObject({
      result: "subscription_ended",
    });
    const [expired] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_cancel_1"));
    expect(expired?.subscriptionStatus).toBe("expired");
    expect(expired?.subscriptionEndedAt?.getTime()).toBe(canceledAt.getTime());

    // The same program gets a second partner; a click after the old subscription ended claims
    // the returning customer for the new partner on the new subscription's first payment.
    sequence += 1;
    const partnerB = await createPartnerForTest(db, original.programId, {
      name: `Paddle Partner ${sequence}`,
      email: `paddle-partner-${sequence}@example.com`,
    });
    const [codeB] = await db
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerB));
    const clickAt = at(NOW, 6 * DAY);
    const activeB = await findActiveCode(db, codeB?.code ?? "", clickAt);
    if (!activeB) throw new Error("second partner code is not active");
    const clickB = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: activeB,
        source: "snippet",
        landingUrl: "https://saas.example.com/?via=second",
        userAgent: "Mozilla/5.0",
        occurredAt: clickAt,
      },
    );
    const newPaymentAt = at(NOW, 7 * DAY);
    await sendOk(
      paymentEvent({
        transactionId: "txn_cancel_new",
        customerId: "ctm_cancel_1",
        subscriptionId: "sub_cancel_new",
        origin: "web",
        customData: { betterrewards_referral: clickB },
        lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
        occurredAt: newPaymentAt,
      }),
      { now: newPaymentAt },
    );
    expect(await ledgerForPartner(original.partnerId)).toEqual(["earning 1000 pending"]);
    expect(await ledgerForPartner(partnerB)).toEqual(["earning 1000 pending"]);
    const [newReferral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "paddle:ctm_cancel_1"));
    expect(newReferral).toMatchObject({ partnerId: partnerB, clickId: clickB });
  });

  it("14. duplicate deliveries are no-ops and shuffled payment/refund order reaches the same ledger", async () => {
    const first = await seedPartner();
    const paymentA = paymentEvent({
      transactionId: "txn_duplicate_1",
      customerId: "ctm_duplicate_1",
      customData: { betterrewards_referral: first.clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
    });
    await sendOk(paymentA);
    expect(await sendOk(paymentA)).toMatchObject({
      duplicate: true,
      outcomes: [{ result: "duplicate" }],
    });
    const refundA = adjustmentEvent("adjustment.created", {
      id: "adj_duplicate_1",
      action: "refund",
      status: "approved",
      transactionId: "txn_duplicate_1",
      subtotal: 2500,
    });
    await sendOk(refundA);
    expect(await sendOk(refundA)).toMatchObject({
      duplicate: true,
      outcomes: [{ result: "duplicate" }],
    });

    const second = await seedPartner();
    const paymentB = paymentEvent({
      transactionId: "txn_shuffled_1",
      customerId: "ctm_shuffled_1",
      customData: { betterrewards_referral: second.clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 10000, tax: 0 }],
    });
    const refundB = adjustmentEvent(
      "adjustment.created",
      {
        id: "adj_shuffled_1",
        action: "refund",
        status: "approved",
        transactionId: "txn_shuffled_1",
        subtotal: 2500,
      },
      at(NOW, DAY),
    );
    // Shuffled: the refund arrives before the payment it belongs to.
    expect((await sendOk(refundB, { now: at(NOW, DAY) })).outcomes[0]).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    await sendOk(paymentB);
    expect(await ledgerFor("ctm_duplicate_1")).toEqual([
      "earning 2000 pending",
      "reversal -500 pending",
    ]);
    expect(await ledgerFor("ctm_shuffled_1")).toEqual([
      "earning 2000 pending",
      "reversal -500 pending",
    ]);
  });

  it("15. excludes tax, applies discounts, and supports zero-decimal JPY", async () => {
    const { clickId } = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_tax_1",
        customerId: "ctm_tax_1",
        customData: { betterrewards_referral: clickId },
        lines: [{ productId: "pro_fixture_a", subtotal: 10000, discount: 2000, tax: 900 }],
      }),
    );
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "paddle:txn_tax_1"));
    expect(earning).toMatchObject({ amount: 1600, currency: "usd", commissionableRevenue: 8000 });
    expect(await ledgerFor("ctm_tax_1")).toEqual(["earning 1600 pending"]);

    // Paddle amounts are already in the lowest denomination: JPY has no decimal places.
    const jpy = await seedPartner();
    await sendOk(
      paymentEvent({
        transactionId: "txn_jpy_1",
        customerId: "ctm_jpy_1",
        customData: { betterrewards_referral: jpy.clickId },
        currencyCode: "JPY",
        lines: [{ productId: "pro_fixture_a", subtotal: 10000, discount: 1000, tax: 0 }],
      }),
    );
    const [jpyEarning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "paddle:txn_jpy_1"));
    expect(jpyEarning).toMatchObject({
      amount: 1800,
      currency: "jpy",
      commissionableRevenue: 9000,
    });
    expect(await ledgerFor("ctm_jpy_1")).toEqual(["earning 1800 pending"]);
  });

  it("earns on what was charged when customer credit paid part of the transaction", async () => {
    const { clickId } = await seedPartner();
    const event = paymentEvent({
      transactionId: "txn_credit_1",
      customerId: "ctm_credit_1",
      customData: { betterrewards_referral: clickId },
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
    });
    // 2000 of the 5000 total came from the customer's credit balance.
    event.data.details.totals.credit = "2000";
    event.data.details.totals.grand_total = "3000";
    await sendOk(event);
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "paddle:txn_credit_1"));
    expect(earning).toMatchObject({ amount: 600, commissionableRevenue: 3000 });
  });

  it("16. earns only on eligible product lines and counts a null product", async () => {
    const { clickId } = await seedPartner({ program: { webProductIds: ["pro_elig_a"] } });
    await sendOk(
      paymentEvent({
        transactionId: "txn_elig_1",
        customerId: "ctm_elig_1",
        customData: { betterrewards_referral: clickId },
        lines: [
          { productId: "pro_elig_a", productName: "Eligible", subtotal: 3000, tax: 300 },
          { productId: "pro_elig_b", productName: "Other", subtotal: 2000, tax: 200 },
          { productId: null, subtotal: 1000, tax: 0 },
        ],
      }),
    );
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "paddle:txn_elig_1"));
    expect(earning).toMatchObject({ amount: 800, commissionableRevenue: 4000 });
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, earning?.id ?? ""))
      .orderBy(commissionEntryItems.position);
    expect(items.map((item) => [item.productId, item.amount, item.eligible])).toEqual([
      ["pro_elig_a", 3000, true],
      ["pro_elig_b", 2000, false],
      [null, 1000, true],
    ]);
    expect(await ledgerFor("ctm_elig_1")).toEqual(["earning 800 pending"]);
  });

  it("17. an install-check click credits nobody and records the attribution check", async () => {
    const testClick = installCheckClickId(AUTH_SECRET);
    const event = paymentEvent({
      transactionId: "txn_install_check_1",
      customerId: "ctm_install_check_1",
      customData: { betterrewards_referral: testClick },
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
    });
    const body = await sendOk(event);
    expect(body.outcomes[0]).toMatchObject({ result: "unattributed", reason: "install_check" });
    expect(await ledgerFor("ctm_install_check_1")).toEqual([]);
    expect(
      await db.$count(referrals, eq(referrals.customerKey, "paddle:ctm_install_check_1")),
    ).toBe(0);
    const [row] = await db.select({ at: settings.attributionVerifiedAt }).from(settings);
    expect(row?.at?.getTime()).toBe(NOW.getTime());
  });

  it("18. refuses missing/invalid signatures, stale timestamps, unconfigured webhooks and oversized bodies without recording", async () => {
    const event = paymentEvent({
      transactionId: "txn_security_1",
      customerId: "ctm_security_1",
      lines: [{ productId: "pro_fixture_a", subtotal: 5000, tax: 0 }],
    });
    const body = JSON.stringify(event);

    const unconfigured = await ingestPaddleWebhook({
      request: paddleWebhookRequest({ body }),
      db,
      env: { AUTH_SECRET, PADDLE_API_KEY: undefined, PADDLE_WEBHOOK_SECRET: undefined },
      jobs: JOBS,
      now: () => NOW,
    });
    expect(unconfigured.status).toBe(503);

    const missing = await ingestPaddleWebhook({
      request: new Request("https://rewards.example.com/api/webhooks/billing/paddle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      db,
      env: WEBHOOK_ENV,
      jobs: JOBS,
      now: () => NOW,
    });
    expect(missing.status).toBe(400);

    const wrongSecret = await send(event, { secret: "wrong-secret" });
    expect(wrongSecret.status).toBe(400);
    expect(await wrongSecret.text()).not.toContain("wrong-secret");

    const valid = paddleWebhookRequest({ body, now: NOW });
    const tampered = await ingestPaddleWebhook({
      request: new Request(valid.url, {
        method: "POST",
        headers: valid.headers,
        body: `${body} `,
      }),
      db,
      env: WEBHOOK_ENV,
      jobs: JOBS,
      now: () => NOW,
    });
    expect(tampered.status).toBe(400);

    const staleTs = Math.floor(NOW.getTime() / 1000) - 301;
    const stale = await send(event, { timestamp: staleTs });
    expect(stale.status).toBe(400);
    const futureTs = Math.floor(NOW.getTime() / 1000) + 301;
    const future = await send(event, { timestamp: futureTs });
    expect(future.status).toBe(400);

    const tooLarge = await send(event, { maxBytes: 16 });
    expect(tooLarge.status).toBe(413);

    expect(await db.$count(billingEvents)).toBe(0);
  });

  it("19. setup validates the key, creates/reuses the endpoint, imports the catalog, accepts a manual secret and refuses environment-managed edits", async () => {
    const api = createFakePaddleApi({ expectedApiKey: PADDLE_TEST_API_KEY });
    const env: PaddleEnv = {
      AUTH_SECRET,
      PADDLE_API_KEY: undefined,
      PADDLE_WEBHOOK_SECRET: undefined,
    };
    const deps = { db, env, appUrl: APP_URL };

    await expect(
      savePaddleConfig(deps, { apiKey: PADDLE_WRONG_API_KEY, mode: "sandbox" }, "usr_owner", {
        fetch: api.fetch,
      }),
    ).rejects.toMatchObject({ code: "invalid_key" });
    expect(await db.$count(billingProviderConfigs)).toBe(0);

    const first = await savePaddleConfig(
      deps,
      { apiKey: PADDLE_TEST_API_KEY, mode: "sandbox" },
      "usr_owner",
      { fetch: api.fetch },
    );
    expect(first).toMatchObject({
      ok: true,
      mode: "sandbox",
      webhook: "created",
      catalog: { products: 2, prices: 2 },
    });
    expect(api.endpoints).toHaveLength(1);
    const createRequest = api.requests.find(
      (request) => request.method === "POST" && request.path === "/notification-settings",
    );
    expect(createRequest?.body).toMatchObject({
      type: "url",
      destination: `${APP_URL}/api/webhooks/billing/paddle`,
      subscribed_events: [...PADDLE_REQUIRED_EVENTS],
    });
    const [configRow] = await db.select().from(billingProviderConfigs);
    expect(configRow?.secretsEncrypted).toBeTruthy();
    expect(configRow?.secretsEncrypted).not.toContain(PADDLE_TEST_API_KEY);
    const stored = await paddleCredentials.read(db, env);
    expect(stored).toMatchObject({
      provider: "paddle",
      apiKey: PADDLE_TEST_API_KEY,
      apiKeySource: "database",
      mode: "sandbox",
      source: "database",
      webhookEndpointId: api.endpoints[0]?.id,
      webhookSecret: api.endpoints[0]?.endpoint_secret_key,
      webhookSecretSource: "database",
    });
    expect(JSON.stringify(stored)).not.toContain("endpoint_secret_key");
    expect(await testPaddleConnection(db, env, { fetch: api.fetch })).toEqual({
      ok: true,
      mode: "sandbox",
    });
    expect(await importPaddleCatalogFromCredentials(db, env, { fetch: api.fetch })).toEqual({
      products: 2,
      prices: 2,
    });
    const view = await paddleConnector.admin.view({
      db,
      env,
      jobs: JOBS,
      appUrl: APP_URL,
      canEdit: true,
    });
    expect(view).toMatchObject({
      connected: true,
      verified: true,
      mode: "sandbox",
      source: "database",
      apiKeyConfigured: true,
      webhookSecretConfigured: true,
      webhookUrl: `${APP_URL}/api/webhooks/billing/paddle`,
      webhookEndpointManaged: true,
      requiredEvents: [...PADDLE_REQUIRED_EVENTS],
    });
    expect(view.catalog).toHaveLength(2);

    const second = await savePaddleConfig(
      deps,
      { apiKey: PADDLE_TEST_API_KEY, mode: "sandbox" },
      "usr_owner",
      { fetch: api.fetch },
    );
    expect(second.webhook).toBe("reused");
    expect(api.endpoints).toHaveLength(1);
    expect(
      api.requests.filter(
        (request) => request.method === "POST" && request.path === "/notification-settings",
      ),
    ).toHaveLength(1);

    const manual = await savePaddleConfig(
      deps,
      {
        apiKey: PADDLE_TEST_API_KEY,
        webhookSecret: "pdl_ntfset_manual_secret_1",
        mode: "sandbox",
      },
      "usr_owner",
      { fetch: api.fetch },
    );
    expect(manual.webhook).toBe("manual");
    const manualView = await paddleConnector.admin.view({
      db,
      env,
      jobs: JOBS,
      appUrl: APP_URL,
      canEdit: true,
    });
    expect(manualView).toMatchObject({
      connected: true,
      verified: true,
      source: "database",
      apiKeyConfigured: true,
      webhookSecretConfigured: true,
      webhookEndpointManaged: false,
    });

    await paddleConnector.admin.disconnect(
      { db, env, jobs: JOBS, appUrl: APP_URL, canEdit: true },
      "usr_owner",
    );
    const removed = await paddleConnector.admin.view({
      db,
      env,
      jobs: JOBS,
      appUrl: APP_URL,
      canEdit: true,
    });
    expect(removed).toMatchObject({
      connected: false,
      verified: false,
      source: "none",
      apiKeyConfigured: false,
      webhookSecretConfigured: false,
    });

    // A key that can authenticate but cannot create a notification setting still saves, and
    // the owner can paste the secret of a manually created endpoint.
    const limitedApi = createFakePaddleApi({ expectedApiKey: PADDLE_TEST_API_KEY });
    limitedApi.failures.notificationSettings = "fail";
    const fallback = await savePaddleConfig(
      deps,
      { apiKey: PADDLE_TEST_API_KEY, mode: "sandbox" },
      "usr_owner",
      { fetch: limitedApi.fetch },
    );
    expect(fallback.webhook).toBe("manual");
    const fallbackView = await paddleConnector.admin.view({
      db,
      env,
      jobs: JOBS,
      appUrl: APP_URL,
      canEdit: true,
    });
    expect(fallbackView).toMatchObject({
      connected: false,
      verified: false,
      source: "database",
      apiKeyConfigured: true,
      webhookSecretConfigured: false,
      webhookEndpointManaged: false,
    });
    await savePaddleConfig(
      deps,
      { apiKey: PADDLE_TEST_API_KEY, webhookSecret: "pdl_ntfset_manual_secret_2" },
      "usr_owner",
      { fetch: limitedApi.fetch },
    );
    const readyView = await paddleConnector.admin.view({
      db,
      env,
      jobs: JOBS,
      appUrl: APP_URL,
      canEdit: true,
    });
    expect(readyView).toMatchObject({
      connected: true,
      verified: true,
      webhookSecretConfigured: true,
      webhookEndpointManaged: false,
    });

    // A key from before May 2025 does not name its environment: the live API is asked as well, and
    // the sandbox endpoint's secret is not kept for it.
    const legacyApi = createFakePaddleApi({ expectedApiKey: "legacy_live_key" });
    legacyApi.failures.notificationSettings = "fail";
    const legacyFetch: typeof fetch = async (request, init) => {
      const { host } = new URL(request instanceof Request ? request.url : request);
      return host === "api.paddle.com"
        ? legacyApi.fetch(request, init)
        : Response.json({ error: { code: "forbidden" } }, { status: 403 });
    };
    expect(
      await savePaddleConfig(deps, { apiKey: "legacy_live_key" }, "usr_owner", {
        fetch: legacyFetch,
      }),
    ).toMatchObject({ mode: "live", webhook: "manual" });
    expect(await paddleCredentials.read(db, env)).toMatchObject({
      apiKey: "legacy_live_key",
      mode: "live",
      webhookSecret: null,
    });
    // The signing secret is added later without entering the key again.
    await savePaddleConfig(deps, { apiKey: "", webhookSecret: "pdl_ntfset_live" }, "usr_owner", {
      fetch: legacyFetch,
    });
    expect(await paddleCredentials.read(db, env)).toMatchObject({
      apiKey: "legacy_live_key",
      mode: "live",
      webhookSecret: "pdl_ntfset_live",
    });

    const managedEnv: PaddleEnv = {
      AUTH_SECRET,
      PADDLE_API_KEY: PADDLE_TEST_API_KEY,
      PADDLE_WEBHOOK_SECRET: "env_webhook_secret",
    };
    const managedDeps = { db, env: managedEnv, jobs: JOBS, appUrl: APP_URL, canEdit: true };
    const managedView = await paddleConnector.admin.view(managedDeps);
    expect(managedView).toMatchObject({
      source: "environment",
      apiKeyConfigured: true,
      webhookSecretConfigured: true,
      connected: true,
      verified: true,
    });
    const save = paddleConnector.admin.save;
    if (!save) throw new Error("Paddle has no save action");
    await expect(save.run(managedDeps, { apiKey: "new_key" }, "usr_owner")).rejects.toMatchObject({
      code: "managed_by_environment",
    });
    await expect(paddleConnector.admin.disconnect(managedDeps, "usr_owner")).rejects.toMatchObject({
      code: "managed_by_environment",
    });
  });

  it("20. turns program coupon templates into Paddle discounts, toggles them, checks taken codes and maps existing codes", async () => {
    const api = createFakePaddleApi({ expectedApiKey: PADDLE_TEST_API_KEY });
    const client = createPaddleClient({
      apiKey: PADDLE_TEST_API_KEY,
      mode: "sandbox",
      fetch: api.fetch,
    });
    const issuer = createPaddlePromotionCodes(client);
    const env: PaddleEnv = {
      AUTH_SECRET,
      PADDLE_API_KEY: undefined,
      PADDLE_WEBHOOK_SECRET: undefined,
    };

    const programId = await createProgramForTest(
      db,
      {
        name: "Paddle Promo Program",
        discount: { bps: 1000, duration: "repeating", months: 3 },
        webProductIds: ["pro_fixture_a"],
      },
      { promotions: issuer },
    );
    const [programRow] = await db.select().from(programs).where(eq(programs.id, programId));
    expect(programRow?.couponId).toMatch(/^brc1_/);
    expect(decodeCouponTemplate(programRow?.couponId ?? "")).toEqual({
      name: "Paddle Promo Program",
      percentOff: 10,
      duration: "repeating",
      durationInMonths: 3,
      appliesToProducts: ["pro_fixture_a"],
    });
    expect(api.discounts).toHaveLength(0);

    const partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Promo Partner", email: "promo-partner@example.com" },
      { promotions: issuer },
    );
    const [promoRow] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, partnerId));
    if (!promoRow) throw new Error("no promotion code created");
    const discount = api.discounts.find((row) => row.id === promoRow.externalId);
    expect(discount).toMatchObject({
      type: "percentage",
      amount: "10",
      recur: true,
      maximum_recurring_intervals: 3,
      restrict_to: ["pro_fixture_a"],
      status: "active",
      enabled_for_checkout: true,
    });
    expect(discount?.code?.toLowerCase()).toBe(promoRow.code.toLowerCase());
    expect(discount?.custom_data).toMatchObject({
      source: "betterrewards",
      betterrewards_partner_id: partnerId,
    });
    expect(await issuer.isPromotionCodeTaken(promoRow.code)).toBe(true);
    expect(await issuer.isPromotionCodeTaken("NOTTAKEN")).toBe(false);
    expect(await isCodeAvailable(db, issuer, promoRow.code)).toBe(false);
    expect(await isCodeAvailable(db, issuer, "FRESHCODE")).toBe(true);

    await issuer.setPromotionCodeActive(promoRow.externalId, false);
    expect(api.discounts.find((row) => row.id === promoRow.externalId)?.status).toBe("archived");
    expect(await issuer.promotionCodeActive(promoRow.externalId)).toBe(false);
    await issuer.setPromotionCodeActive(promoRow.externalId, true);
    expect(await issuer.promotionCodeActive(promoRow.externalId)).toBe(true);
    expect(await issuer.promotionCodeActive("dsc_missing")).toBeNull();

    const repeating = await issuer.createCoupon({
      name: "Repeat 20",
      percentOff: 20,
      duration: "repeating",
      durationInMonths: 2,
      appliesToProducts: ["pro_fixture_a"],
    });
    const repeated = await issuer.createPromotionCode({
      couponId: repeating,
      code: "REPEAT20",
      metadata: { extra: "yes" },
    });
    expect(api.discounts.find((row) => row.id === repeated.id)).toMatchObject({
      amount: "20",
      recur: true,
      maximum_recurring_intervals: 2,
      restrict_to: ["pro_fixture_a"],
      code: "REPEAT20",
    });

    api.discounts.push({
      id: "dsc_mapped_1",
      status: "active",
      description: "Mapped 15%",
      enabled_for_checkout: true,
      code: "MAPPED15",
      type: "percentage",
      amount: "15",
      recur: false,
      maximum_recurring_intervals: null,
      restrict_to: ["pro_fixture_a"],
      times_used: 0,
      custom_data: null,
    });
    sequence += 1;
    const mappedPartner = await createPartnerForTest(
      db,
      programId,
      { name: `Mapped Partner ${sequence}`, email: `mapped-${sequence}@example.com` },
      { promotions: issuer },
    );
    expect([...(await issuer.findPromotionCodes(["mapped15", "NOTTAKEN"]))]).toMatchObject([
      ["mapped15", { id: "dsc_mapped_1", code: "MAPPED15" }],
    ]);
    await mapPromotionCode(db, issuer, mappedPartner, "dsc_mapped_1", "usr_owner");
    const [mappedRow] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.externalId, "dsc_mapped_1"));
    expect(mappedRow).toMatchObject({
      partnerId: mappedPartner,
      code: "MAPPED15",
      origin: "mapped",
    });
    expect(decodeCouponTemplate(mappedRow?.couponId ?? "")).toEqual({
      name: "Mapped 15%",
      percentOff: 15,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: ["pro_fixture_a"],
    });
    expect(await promotionCodePartner(db, ["dsc_mapped_1"])).toBe(mappedPartner);
    expect(await issuer.retrievePromotionCode("dsc_missing")).toBeNull();

    const foreverCoupon = await issuer.createCoupon({
      name: "Forever 25",
      percentOff: 25,
      duration: "forever",
      durationInMonths: null,
      appliesToProducts: [],
    });
    const forever = await issuer.createPromotionCode({
      couponId: foreverCoupon,
      code: "FOREVER25",
      metadata: {},
    });
    expect(api.discounts.find((row) => row.id === forever.id)).toMatchObject({
      amount: "25",
      recur: true,
      maximum_recurring_intervals: null,
      code: "FOREVER25",
    });

    const connectorIssuer = await paddleConnector.promotionCodes?.({
      db,
      env: { ...env, PADDLE_API_KEY: PADDLE_TEST_API_KEY },
    });
    expect(connectorIssuer).not.toBeNull();
    const offlineCoupon = await connectorIssuer!.createCoupon({
      name: "Offline",
      percentOff: 5,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: [],
    });
    expect(decodeCouponTemplate(offlineCoupon).percentOff).toBe(5);
  });
});
