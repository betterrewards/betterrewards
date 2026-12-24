import { CLICK_ENV } from "../helpers/clicks";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { billingConnector } from "~/server/billing/connectors";
import { createDodoClient } from "~/server/billing/providers/dodo/client";
import { dodoCredentials, type DodoEnv } from "~/server/billing/providers/dodo/config";
import { importDodoCatalogForDeps } from "~/server/billing/providers/dodo/setup";
import { createDodoPromotionCodeIssuer } from "~/server/billing/providers/dodo/promotion-codes";
import type { Database } from "~/server/db/index";
import {
  billingEvents,
  billingProviderConfigs,
  commissionEntries,
  commissionEntryItems,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  webPrices,
  webProducts,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDueEntries } from "~/server/services/ledger";
import { installCheckClickId } from "~/server/services/install";
import { isCodeAvailable } from "~/server/services/codes";
import { mapPromotionCode, syncPromotionCode } from "~/server/services/partners";
import { decodeCouponTemplate } from "~/server/billing/web/coupons";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import {
  DODO_TEST_SECRET,
  disputeEvent,
  DODO_BASE,
  dodoAt,
  paymentSucceeded,
  refundSucceeded,
  subscriptionEvent,
} from "../fixtures/dodo";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf } from "../helpers/ledger";
import { postWebBillingWebhook, standardWebhookSigner } from "../helpers/web-billing";

const AUTH_SECRET = "d".repeat(32);
const ENV: DodoEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  DODO_API_KEY: undefined,
  DODO_WEBHOOK_SECRET: undefined,
};
const JOBS: JobSender = { send: async () => "job" };

let idSeq = 0;
const nextId = (label: string) => `evt_${label}_${++idSeq}`;

function ledgerText(rows: Awaited<ReturnType<typeof ledgerOf>>): string[] {
  return rows
    .map(
      (row) =>
        `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`,
    )
    .toSorted();
}

async function outcomeOf(response: Response) {
  expect(response.status).toBe(200);
  return (await response.json()) as {
    received: boolean;
    duplicate: boolean;
    outcomes: Array<Record<string, unknown>>;
  };
}

describe("Dodo Payments billing end-to-end", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });
  afterAll(async () => {
    await drop();
  });
  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db, { id: "usr_owner", email: "owner@example.com" });
    idSeq = 0;
  });

  async function seedConnection(options: { secret?: string | null; apiKey?: string | null } = {}) {
    if (options.secret === null) return;
    await dodoCredentials.save(db, ENV, {
      apiKey: options.apiKey === undefined ? "dodo_test_webhook_key_1234" : options.apiKey,
      webhookSecret: options.secret ?? DODO_TEST_SECRET,
      mode: "sandbox",
      config: {
        keyValid: true,
        apiKeyConfigured: true,
        webhookConfigured: true,
      },
      actorUserId: "usr_owner",
    });
  }

  async function post(
    event: unknown,
    options: {
      webhookId?: string;
      secret?: string;
      now?: Date;
      headers?: Record<string, string>;
      signer?: Parameters<typeof postWebBillingWebhook>[0]["signer"];
      rawBody?: string;
    } = {},
  ) {
    return postWebBillingWebhook({
      provider: "dodo",
      body: options.rawBody ?? (event as Record<string, unknown>),
      secret: options.secret ?? DODO_TEST_SECRET,
      webhookId: options.webhookId ?? nextId("hook"),
      now: options.now,
      headers: options.headers,
      signer: options.signer,
      db,
      env: ENV,
      jobs: JOBS,
    });
  }

  async function seedProgram(overrides: Parameters<typeof createProgramForTest>[1] = {}) {
    return createProgramForTest(db, {
      name: `Dodo Program ${++idSeq}`,
      destinationUrl: "https://saas.example.com/",
      rate: { type: "percent", bps: 2000 },
      duration: { kind: "lifetime" },
      holdDays: 7,
      attributionWindowDays: 30,
      webProductIds: [],
      ...overrides,
    });
  }

  async function seedPartner(
    programId: string,
    options: { name?: string; email?: string; clickAt?: Date } = {},
  ) {
    const n = ++idSeq;
    const email = options.email ?? `dodopartner${n}@example.com`;
    const partnerId = await createPartnerForTest(db, programId, {
      name: options.name ?? `Dodo Partner ${n}`,
      email,
    });
    const [codeRow] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const code = codeRow?.code ?? "";
    const active = await findActiveCode(db, code);
    if (!active) throw new Error("partner has no active referral code");
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: active,
        source: "snippet",
        landingUrl: `https://saas.example.com/?via=${code}`,
        userAgent: "Mozilla/5.0",
        occurredAt: options.clickAt ?? new Date(DODO_BASE.getTime() - 3_600_000),
      },
    );
    return { partnerId, code, clickId, email };
  }

  it("attributes a one-time payment by checkout metadata (scenario 1)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);

    const response = await post(
      paymentSucceeded({
        payment_id: "pay_onetime_1",
        total_amount: 2000,
        metadata: { betterrewards_referral: clickId },
      }),
    );
    const body = await outcomeOf(response);
    expect(body).toMatchObject({
      received: true,
      duplicate: false,
      outcomes: [{ result: "earned", amount: 400, currency: "usd" }],
    });
    const rows = await ledgerOf(db, { partnerId });
    expect(ledgerText(rows)).toEqual(["earning 400 pending"]);
    const [referral] = await db.select().from(referrals).where(eq(referrals.partnerId, partnerId));
    expect(referral).toMatchObject({
      customerKey: "dodo:cus_test_1",
      clickId,
      promotionCodeId: null,
    });
  });

  it("attributes a subscription's first payment and keeps renewals earning without a click (scenario 2)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);

    const first = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_sub_first",
          subscription_id: "sub_1",
          charge_type: "new",
          metadata: { betterrewards_referral: clickId },
        }),
      ),
    );
    expect(first.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });

    const renewal = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_sub_renewal_1",
            subscription_id: "sub_1",
            charge_type: "renewal",
            product_cart: null,
            metadata: {},
          },
          dodoAt(30 * 86_400_000),
        ),
      ),
    );
    expect(renewal.outcomes[0]).toMatchObject({
      result: "earned",
      amount: 400,
      decision: "existing",
    });
    expect(ledgerText(await ledgerOf(db, { partnerId }))).toEqual([
      "earning 400 pending",
      "earning 400 pending",
    ]);
  });

  it("attributes by promotion code and lets the code beat a click (scenario 3)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const clicked = await seedPartner(programId, { name: "Clicked Partner" });
    const coded = await seedPartner(programId, { name: "Coded Partner" });
    await db.insert(promotionCodes).values({
      id: "prc_coded",
      partnerId: coded.partnerId,
      programId,
      code: "CODED20",
      externalId: "dsc_coded20",
      couponId: "brc1_dummy",
      origin: "created",
      active: true,
    });

    const body = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_code_1",
          metadata: { betterrewards_referral: clicked.clickId },
          discounts: [{ discount_id: "dsc_coded20", code: "CODED20" }],
        }),
      ),
    );
    expect(body.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });
    expect(await ledgerOf(db, { partnerId: coded.partnerId })).toHaveLength(1);
    expect(ledgerText(await ledgerOf(db, { partnerId: clicked.partnerId }))).toEqual([]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.partnerId, coded.partnerId));
    expect(referral).toMatchObject({
      source: "promotion_code",
      customerKey: "dodo:cus_test_1",
    });
  });

  it("does not pay a partner who buys through their own link (scenario 4)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId, email } = await seedPartner(programId);
    const body = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_self_1",
          metadata: { betterrewards_referral: clickId },
          customer: { customer_id: "cus_self", email, name: "Self Buyer" },
        }),
      ),
    );
    expect(body.outcomes[0]).toMatchObject({ result: "unattributed" });
    expect(ledgerText(await ledgerOf(db, { partnerId }))).toEqual([]);
  });

  it("applies first-payment, fixed-months and lifetime commission durations (scenario 5)", async () => {
    await seedConnection();

    const firstProgram = await seedProgram({ duration: { kind: "first_payment" } });
    const firstPartner = await seedPartner(firstProgram);
    await post(
      paymentSucceeded({
        payment_id: "pay_dur_first_1",
        subscription_id: "sub_dur_first",
        charge_type: "new",
        metadata: { betterrewards_referral: firstPartner.clickId },
      }),
    );
    await post(
      paymentSucceeded(
        {
          payment_id: "pay_dur_first_2",
          subscription_id: "sub_dur_first",
          charge_type: "renewal",
          metadata: {},
        },
        dodoAt(86_400_000),
      ),
    );
    expect(ledgerText(await ledgerOf(db, { partnerId: firstPartner.partnerId }))).toEqual([
      "earning 400 pending",
    ]);

    const lifetimeProgram = await seedProgram({ duration: { kind: "lifetime" } });
    const lifetimePartner = await seedPartner(lifetimeProgram);
    for (const [index, offset] of [0, 86_400_000, 40 * 86_400_000].entries()) {
      await post(
        paymentSucceeded(
          {
            payment_id: `pay_dur_life_${index}`,
            subscription_id: "sub_dur_life",
            charge_type: index === 0 ? "new" : "renewal",
            metadata: index === 0 ? { betterrewards_referral: lifetimePartner.clickId } : {},
            customer: { customer_id: "cus_dur_life", email: "life@example.com" },
          },
          dodoAt(offset),
        ),
      );
    }
    expect(await ledgerOf(db, { partnerId: lifetimePartner.partnerId })).toHaveLength(3);

    const fixedProgram = await seedProgram({
      duration: { kind: "fixed_months", months: 2 },
    });
    // The commission duration is anchored on the first earning, created now; base this run's
    // payments around the present so the second month is inside the window and the third is out.
    const base = new Date(Date.now() + 60_000);
    const fixedPartner = await seedPartner(fixedProgram, {
      clickAt: new Date(base.getTime() - 3_600_000),
    });
    await post(
      paymentSucceeded(
        {
          payment_id: "pay_dur_fixed_0",
          subscription_id: "sub_dur_fixed",
          charge_type: "new",
          metadata: { betterrewards_referral: fixedPartner.clickId },
          customer: { customer_id: "cus_dur_fixed", email: "fixed@example.com" },
          created_at: base.toISOString(),
        },
        base,
      ),
    );
    await post(
      paymentSucceeded(
        {
          payment_id: "pay_dur_fixed_1",
          subscription_id: "sub_dur_fixed",
          charge_type: "renewal",
          metadata: {},
          customer: { customer_id: "cus_dur_fixed", email: "fixed@example.com" },
          created_at: new Date(base.getTime() + 10 * 86_400_000).toISOString(),
        },
        base,
      ),
    );
    await post(
      paymentSucceeded(
        {
          payment_id: "pay_dur_fixed_2",
          subscription_id: "sub_dur_fixed",
          charge_type: "renewal",
          metadata: {},
          customer: { customer_id: "cus_dur_fixed", email: "fixed@example.com" },
          created_at: new Date(base.getTime() + 70 * 86_400_000).toISOString(),
        },
        base,
      ),
    );
    expect(ledgerText(await ledgerOf(db, { partnerId: fixedPartner.partnerId }))).toEqual([
      "earning 400 pending",
      "earning 400 pending",
    ]);
  });

  it("locks a referral on a $0 trial payment and earns on the first paid one (scenario 6)", async () => {
    await seedConnection();
    const programId = await seedProgram({ duration: { kind: "first_payment" } });
    const { partnerId, clickId } = await seedPartner(programId);

    const trial = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_trial_0",
          total_amount: 0,
          tax: 0,
          subscription_id: "sub_trial",
          charge_type: "new",
          metadata: { betterrewards_referral: clickId },
        }),
      ),
    );
    expect(trial.outcomes[0]).toMatchObject({ result: "skipped", reason: "nothing_paid" });
    expect(await ledgerOf(db, { partnerId })).toEqual([]);
    const [referral] = await db.select().from(referrals).where(eq(referrals.partnerId, partnerId));
    expect(referral).toMatchObject({ customerKey: "dodo:cus_test_1", clickId });

    const paid = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_trial_1",
            subscription_id: "sub_trial",
            charge_type: "renewal",
            metadata: {},
          },
          dodoAt(15 * 86_400_000),
        ),
      ),
    );
    expect(paid.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });
  });

  it("keeps the referral on a plan change and earns on the prorated charge (scenario 7)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);

    await post(
      paymentSucceeded({
        payment_id: "pay_plan_0",
        subscription_id: "sub_plan",
        charge_type: "new",
        metadata: { betterrewards_referral: clickId },
      }),
    );
    const planChanged = await post(
      subscriptionEvent(
        "subscription.plan_changed",
        {
          subscription_id: "sub_plan",
          product_id: "prod_pro",
          metadata: { betterrewards_referral: clickId },
        },
        dodoAt(86_400_000),
      ),
    );
    expect(planChanged.status).toBe(200);
    const upgrade = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_plan_1",
            subscription_id: "sub_plan",
            charge_type: "plan_change",
            total_amount: 1000,
            tax: 100,
            metadata: {},
          },
          dodoAt(86_400_000),
        ),
      ),
    );
    // (1000 - 100) * 20% = 180, on what the proration charged.
    expect(upgrade.outcomes[0]).toMatchObject({ result: "earned", amount: 180 });
    expect(ledgerText(await ledgerOf(db, { partnerId }))).toEqual([
      "earning 180 pending",
      "earning 400 pending",
    ]);
    expect(await db.select().from(referrals)).toHaveLength(1);
  });

  it("voids a full refund before approval and leaves an approved commission alone (scenario 8)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const early = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_refund_early",
        metadata: { betterrewards_referral: early.clickId },
      }),
    );
    const earlyRefund = await outcomeOf(
      await post(
        refundSucceeded({ refund_id: "rfd_early", payment_id: "pay_refund_early", amount: 2000 }),
      ),
    );
    expect(earlyRefund.outcomes[0]).toMatchObject({ result: "voided" });
    expect(ledgerText(await ledgerOf(db, { partnerId: early.partnerId }))).toEqual([
      "earning 400 void refund",
    ]);

    const approved = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_refund_approved",
        metadata: { betterrewards_referral: approved.clickId },
        customer: { customer_id: "cus_approved", email: "approved@example.com" },
      }),
    );
    await approveDueEntries(db, new Date("2099-01-01T00:00:00.000Z"));
    const lateRefund = await outcomeOf(
      await post(
        refundSucceeded({
          refund_id: "rfd_approved",
          payment_id: "pay_refund_approved",
          amount: 2000,
        }),
      ),
    );
    expect(lateRefund.outcomes[0]).toMatchObject({
      result: "skipped",
      reason: "frozen_after_approval",
    });
    expect(ledgerText(await ledgerOf(db, { partnerId: approved.partnerId }))).toEqual([
      "earning 400 approved",
    ]);
  });

  it("reverses each partial refund's share and adds them up (scenario 9)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_partial",
        metadata: { betterrewards_referral: clickId },
      }),
    );
    const first = await outcomeOf(
      await post(
        refundSucceeded({
          refund_id: "rfd_p1",
          payment_id: "pay_partial",
          amount: 500,
          is_partial: true,
        }),
      ),
    );
    expect(first.outcomes[0]).toMatchObject({ result: "reversed", amount: -100 });
    const second = await outcomeOf(
      await post(
        refundSucceeded({
          refund_id: "rfd_p2",
          payment_id: "pay_partial",
          amount: 700,
          is_partial: true,
        }),
      ),
    );
    expect(second.outcomes[0]).toMatchObject({ result: "reversed", amount: -140 });
    expect(ledgerText(await ledgerOf(db, { partnerId }))).toEqual([
      "earning 400 pending",
      "reversal -100 pending",
      "reversal -140 pending",
    ]);
  });

  it("applies a refund delivered before its payment once the payment lands (scenario 10)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);

    const before = await outcomeOf(
      await post(
        refundSucceeded({
          refund_id: "rfd_early_payment",
          payment_id: "pay_late",
          amount: 500,
          is_partial: true,
        }),
      ),
    );
    expect(before.outcomes[0]).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    const [stored] = await db
      .select()
      .from(billingEvents)
      .where(eq(billingEvents.eventType, "refund.succeeded"));
    expect(stored?.refundAmountMinor).toBe(500);
    expect(stored?.refundedPaymentKey).toBe("dodo:pay_late");

    const paid = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_late",
          metadata: { betterrewards_referral: clickId },
        }),
      ),
    );
    expect(paid.outcomes[0]).toMatchObject({
      result: "earned",
      amount: 400,
      refunded: { result: "reversed", amount: -100 },
    });
    expect(ledgerText(await ledgerOf(db, { partnerId }))).toEqual([
      "earning 400 pending",
      "reversal -100 pending",
    ]);
  });

  it("reverses on dispute opened, restores only the dispute share when won, and keeps it when lost (scenario 11)", async () => {
    await seedConnection();
    const programId = await seedProgram();

    const wonPartner = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_dispute_won",
        metadata: { betterrewards_referral: wonPartner.clickId },
        customer: { customer_id: "cus_dispute_won", email: "won@example.com" },
      }),
    );
    await post(
      refundSucceeded({
        refund_id: "rfd_before_dispute",
        payment_id: "pay_dispute_won",
        amount: 500,
        is_partial: true,
      }),
    );
    await post(
      disputeEvent("dispute.opened", {
        dispute_id: "dsp_won",
        payment_id: "pay_dispute_won",
      }),
    );
    expect(ledgerText(await ledgerOf(db, { partnerId: wonPartner.partnerId }))).toEqual([
      "earning 400 pending",
      "reversal -100 pending",
      "reversal -300 pending",
    ]);
    const won = await outcomeOf(
      await post(
        disputeEvent("dispute.won", { dispute_id: "dsp_won", payment_id: "pay_dispute_won" }),
      ),
    );
    expect(won.outcomes[0]).toMatchObject({
      result: "restored",
      voidedReversals: expect.any(Array),
    });
    expect(ledgerText(await ledgerOf(db, { partnerId: wonPartner.partnerId }))).toEqual([
      "earning 400 pending",
      "reversal -100 pending",
      "reversal -300 void refund_reversed",
    ]);

    const lostPartner = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_dispute_lost",
        metadata: { betterrewards_referral: lostPartner.clickId },
        customer: { customer_id: "cus_dispute_lost", email: "lost@example.com" },
      }),
    );
    await post(
      disputeEvent("dispute.opened", {
        dispute_id: "dsp_lost",
        payment_id: "pay_dispute_lost",
      }),
    );
    const lost = await outcomeOf(
      await post(
        disputeEvent("dispute.lost", { dispute_id: "dsp_lost", payment_id: "pay_dispute_lost" }),
      ),
    );
    expect(lost.outcomes[0]).toMatchObject({ result: "ignored" });
    expect(ledgerText(await ledgerOf(db, { partnerId: lostPartner.partnerId }))).toEqual([
      "earning 400 pending",
      "reversal -400 pending",
    ]);
  });

  it("restores a refund whose processing failed (scenario 12)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_failed_refund",
        metadata: { betterrewards_referral: clickId },
      }),
    );
    await post(
      refundSucceeded({
        refund_id: "rfd_will_fail",
        payment_id: "pay_failed_refund",
        amount: 500,
        is_partial: true,
      }),
    );
    const failed = await outcomeOf(
      await post(
        refundSucceeded(
          {
            refund_id: "rfd_will_fail",
            payment_id: "pay_failed_refund",
            amount: 500,
            is_partial: true,
            status: "failed",
          },
          DODO_BASE,
          "refund.failed",
        ),
      ),
    );
    expect(failed.outcomes[0]).toMatchObject({ result: "restored" });
    expect(ledgerText(await ledgerOf(db, { partnerId }))).toEqual([
      "earning 400 pending",
      "reversal -100 void refund_reversed",
    ]);
  });

  it("ends the referral on cancellation or expiry and lets a new subscription follow the rules (scenario 13)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const first = await seedPartner(programId);
    const second = await seedPartner(programId, { clickAt: dodoAt(1500) });

    await post(
      paymentSucceeded({
        payment_id: "pay_cancel_1",
        subscription_id: "sub_cancel",
        charge_type: "new",
        metadata: { betterrewards_referral: first.clickId },
      }),
    );
    const ended = await outcomeOf(
      await post(
        subscriptionEvent(
          "subscription.cancelled",
          {
            subscription_id: "sub_cancel",
            customer: { customer_id: "cus_test_1", email: "buyer@example.com" },
            cancelled_at: dodoAt(1000).toISOString(),
            expires_at: dodoAt(1000).toISOString(),
          },
          dodoAt(1000),
        ),
      ),
    );
    expect(ended.outcomes[0]).toMatchObject({ result: "subscription_ended" });
    const [oldReferral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.partnerId, first.partnerId));
    expect(oldReferral).toMatchObject({ subscriptionStatus: "expired" });
    expect(oldReferral?.subscriptionEndedAt?.getTime()).toBe(dodoAt(1000).getTime());

    // A new subscription after the old one ended follows the new click to the second partner.
    const renewed = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_cancel_2",
            subscription_id: "sub_new",
            charge_type: "new",
            metadata: { betterrewards_referral: second.clickId },
          },
          dodoAt(2000),
        ),
      ),
    );
    expect(renewed.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });
    expect(await ledgerOf(db, { partnerId: first.partnerId })).toHaveLength(1);
    expect(ledgerText(await ledgerOf(db, { partnerId: second.partnerId }))).toEqual([
      "earning 400 pending",
    ]);

    // Expiry for a customer with no new click keeps them on their partner (reactivates the same
    // referral on a later payment), not a new partner.
    const third = await seedPartner(programId);
    await post(
      paymentSucceeded({
        payment_id: "pay_expire_1",
        subscription_id: "sub_expire",
        charge_type: "new",
        metadata: { betterrewards_referral: third.clickId },
        customer: { customer_id: "cus_expire", email: "exp@example.com" },
      }),
    );
    await post(
      subscriptionEvent("subscription.expired", {
        subscription_id: "sub_expire",
        customer: { customer_id: "cus_expire", email: "exp@example.com" },
        expires_at: dodoAt(5000).toISOString(),
      }),
    );
    const again = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_expire_2",
            subscription_id: "sub_expire_2",
            charge_type: "new",
            metadata: {},
            customer: { customer_id: "cus_expire", email: "exp@example.com" },
          },
          dodoAt(6000),
        ),
      ),
    );
    expect(again.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });
    expect(await ledgerOf(db, { partnerId: third.partnerId })).toHaveLength(2);
  });

  it("is idempotent on duplicate deliveries and reaches the same ledger in shuffled order (scenario 14)", async () => {
    await seedConnection();
    const programId = await seedProgram();
    const { partnerId, clickId } = await seedPartner(programId);
    const payment = paymentSucceeded({
      payment_id: "pay_dup",
      metadata: { betterrewards_referral: clickId },
    });
    const webhookId = "evt_dup_fixed";
    const first = await outcomeOf(await post(payment, { webhookId }));
    expect(first.duplicate).toBe(false);
    const second = await outcomeOf(await post(payment, { webhookId }));
    expect(second).toMatchObject({ received: true, duplicate: true });
    expect(await ledgerOf(db, { partnerId })).toHaveLength(1);

    // Two independent histories: payment then refund vs refund then payment.
    const inOrder = await seedPartner(programId, { name: "Ordered" });
    const shuffled = await seedPartner(programId, { name: "Shuffled" });
    const refund = refundSucceeded({
      refund_id: "rfd_order_1",
      payment_id: "pay_order_1",
      amount: 500,
      is_partial: true,
    });
    await post(
      paymentSucceeded({
        payment_id: "pay_order_1",
        metadata: { betterrewards_referral: inOrder.clickId },
        customer: { customer_id: "cus_order_1", email: "order1@example.com" },
      }),
    );
    await post(refund);
    await post(
      refundSucceeded({
        refund_id: "rfd_shuffle_1",
        payment_id: "pay_shuffle_1",
        amount: 500,
        is_partial: true,
      }),
    );
    await post(
      paymentSucceeded({
        payment_id: "pay_shuffle_1",
        metadata: { betterrewards_referral: shuffled.clickId },
        customer: { customer_id: "cus_shuffle_1", email: "shuffle1@example.com" },
      }),
    );
    expect(ledgerText(await ledgerOf(db, { partnerId: inOrder.partnerId }))).toEqual(
      ledgerText(await ledgerOf(db, { partnerId: shuffled.partnerId })),
    );
  });

  it("excludes tax, uses the discounted total, and handles zero- and three-decimal currencies (scenario 15)", async () => {
    await seedConnection();
    const programId = await seedProgram();

    const usd = await seedPartner(programId);
    const usdBody = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_tax_usd",
          total_amount: 1200,
          tax: 200,
          currency: "USD",
          metadata: { betterrewards_referral: usd.clickId },
          customer: { customer_id: "cus_tax_usd", email: "usd@example.com" },
        }),
      ),
    );
    expect(usdBody.outcomes[0]).toMatchObject({ result: "earned", amount: 200, currency: "usd" });
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.partnerId, usd.partnerId));
    expect(entry?.commissionableRevenue).toBe(1000);

    // A partial refund's amount is tax-inclusive too: 600 of 1200 gross is 500 of 1000 net,
    // reversing 20% of 500 = 100 of the 200 commission.
    const usdRefund = await outcomeOf(
      await post(
        refundSucceeded({
          refund_id: "rfd_tax_usd",
          payment_id: "pay_tax_usd",
          amount: 600,
          is_partial: true,
        }),
      ),
    );
    expect(usdRefund.outcomes[0]).toMatchObject({ result: "reversed", amount: -100 });

    const jpy = await seedPartner(programId);
    const jpyBody = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_tax_jpy",
          total_amount: 1000,
          tax: 0,
          currency: "JPY",
          metadata: { betterrewards_referral: jpy.clickId },
          customer: { customer_id: "cus_tax_jpy", email: "jpy@example.com" },
        }),
      ),
    );
    expect(jpyBody.outcomes[0]).toMatchObject({ result: "earned", amount: 200, currency: "jpy" });

    const kwd = await seedPartner(programId);
    const kwdBody = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_tax_kwd",
          total_amount: 1500,
          tax: 500,
          currency: "KWD",
          metadata: { betterrewards_referral: kwd.clickId },
          customer: { customer_id: "cus_tax_kwd", email: "kwd@example.com" },
        }),
      ),
    );
    expect(kwdBody.outcomes[0]).toMatchObject({ result: "earned", amount: 200, currency: "kwd" });
  });

  it("earns only on products the program selected, per line (scenario 16)", async () => {
    await seedConnection();
    const programId = await seedProgram({ webProductIds: ["prod_pro"] });

    const outside = await seedPartner(programId);
    const outsideBody = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_product_outside",
          total_amount: 2000,
          tax: 0,
          product_cart: [{ product_id: "prod_other", quantity: 1 }],
          metadata: { betterrewards_referral: outside.clickId },
          customer: { customer_id: "cus_prod_out", email: "out@example.com" },
        }),
      ),
    );
    expect(outsideBody.outcomes[0]).toMatchObject({
      result: "skipped",
      reason: "no_commissionable_revenue",
    });
    expect(await ledgerOf(db, { partnerId: outside.partnerId })).toEqual([]);

    const mixed = await seedPartner(programId);
    const mixedBody = await outcomeOf(
      await post(
        paymentSucceeded({
          payment_id: "pay_product_mixed",
          total_amount: 2000,
          tax: 200,
          product_cart: [
            { product_id: "prod_pro", quantity: 1 },
            { product_id: "prod_other", quantity: 1 },
          ],
          metadata: { betterrewards_referral: mixed.clickId },
          customer: { customer_id: "cus_prod_mixed", email: "mixed@example.com" },
        }),
      ),
    );
    // Two equal lines: prod_pro gets 1000 - 100 tax = 900 * 20% = 180.
    expect(mixedBody.outcomes[0]).toMatchObject({ result: "earned", amount: 180 });
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.partnerId, mixed.partnerId));
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entry!.id));
    expect(items.map((item) => [item.productId, item.amount, item.eligible])).toEqual([
      ["prod_pro", 900, true],
      ["prod_other", 900, false],
    ]);
  });

  it("records the install check and credits nobody (scenario 17)", async () => {
    await seedConnection();
    await seedProgram();
    const testClickId = installCheckClickId(AUTH_SECRET);
    const at = dodoAt(120_000);
    const body = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_install_check",
            metadata: { betterrewards_referral: testClickId },
          },
          at,
        ),
      ),
    );
    expect(body.outcomes[0]).toMatchObject({ result: "unattributed", reason: "install_check" });
    expect(await db.select().from(referrals)).toEqual([]);
    expect(await db.select().from(commissionEntries)).toEqual([]);
    const [row] = await db.select().from(settings).where(eq(settings.id, 1));
    expect(row?.attributionVerifiedAt?.getTime()).toBe(at.getTime());
  });

  it("remembers subscription webhooks and falls back to one subscription read for attribution", async () => {
    await seedConnection();
    const programId = await seedProgram();

    // A subscription.active webhook carries the subscription's product and metadata; a later
    // payment without its own metadata still attributes from it.
    const cached = await seedPartner(programId);
    const active = await outcomeOf(
      await post(
        subscriptionEvent(
          "subscription.active",
          {
            subscription_id: "sub_cached",
            product_id: "prod_pro",
            metadata: { betterrewards_referral: cached.clickId },
            customer: { customer_id: "cus_cached", email: "cached@example.com" },
          },
          DODO_BASE,
        ),
      ),
    );
    expect(active.outcomes[0]).toMatchObject({ result: "ignored", reason: "subscription_context" });
    const cachedPaid = await outcomeOf(
      await post(
        paymentSucceeded(
          {
            payment_id: "pay_cached_sub",
            subscription_id: "sub_cached",
            charge_type: "new",
            product_cart: null,
            metadata: {},
            customer: { customer_id: "cus_cached", email: "cached@example.com" },
          },
          dodoAt(1000),
        ),
      ),
    );
    expect(cachedPaid.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });
    expect(ledgerText(await ledgerOf(db, { partnerId: cached.partnerId }))).toEqual([
      "earning 400 pending",
    ]);

    // With no click on the payment, no existing referral and no remembered subscription, one
    // GET /subscriptions/{id} supplies the subscription metadata and product.
    const fetched = await seedPartner(programId, {
      clickAt: new Date(Date.now() - 3_600_000),
    });
    const originalFetch = globalThis.fetch;
    const requested: string[] = [];
    globalThis.fetch = async (input) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      requested.push(url.pathname);
      if (url.pathname === "/subscriptions/sub_fetched") {
        return Response.json({
          subscription_id: "sub_fetched",
          product_id: "prod_pro",
          metadata: { betterrewards_referral: fetched.clickId },
          customer: { customer_id: "cus_fetched", email: "fetched@example.com" },
          created_at: new Date(Date.now() - 7_200_000).toISOString(),
        });
      }
      return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
    };
    try {
      const fetchedPaid = await outcomeOf(
        await post(
          paymentSucceeded(
            {
              payment_id: "pay_fetched_sub",
              subscription_id: "sub_fetched",
              charge_type: "new",
              product_cart: null,
              metadata: {},
              customer: { customer_id: "cus_fetched", email: "fetched@example.com" },
            },
            new Date(),
          ),
        ),
      );
      expect(fetchedPaid.outcomes[0]).toMatchObject({ result: "earned", amount: 400 });
      expect(requested).toEqual(["/subscriptions/sub_fetched"]);
      expect(ledgerText(await ledgerOf(db, { partnerId: fetched.partnerId }))).toEqual([
        "earning 400 pending",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("refuses missing, invalid, stale and oversized webhooks and 503 when not configured (scenario 18)", async () => {
    const programId = await seedProgram();
    const partner = await seedPartner(programId);
    const event = paymentSucceeded({
      payment_id: "pay_security",
      metadata: { betterrewards_referral: partner.clickId },
    });

    // Not configured: 503 before reading the body.
    const unconfigured = await post(event);
    expect(unconfigured.status).toBe(503);

    await seedConnection();
    const missingHeaders = await post(event, {
      headers: { "webhook-id": "", "webhook-timestamp": "", "webhook-signature": "" },
    });
    expect(missingHeaders.status).toBe(400);
    const wrongSecret = await post(event, {
      secret: `whsec_${Buffer.from("not-our-secret").toString("base64")}`,
    });
    expect(wrongSecret.status).toBe(400);
    const tampered = await post(event, {
      signer: ({ secret, webhookId, timestamp }) =>
        standardWebhookSigner({
          secret,
          webhookId,
          timestamp,
          body: JSON.stringify({ ...event, tampered: true }),
        }),
    });
    expect(tampered.status).toBe(400);
    const stale = await post(event, { now: new Date(Date.now() - 10 * 60_000) });
    expect(stale.status).toBe(400);
    const future = await post(event, { now: new Date(Date.now() + 10 * 60_000) });
    expect(future.status).toBe(400);
    const tooLarge = await post(event, { rawBody: "x".repeat(1024 * 1024 + 1) });
    expect(tooLarge.status).toBe(413);
    expect(await db.select().from(billingEvents)).toEqual([]);
    expect(await ledgerOf(db, { partnerId: partner.partnerId })).toEqual([]);
  });

  it("validates the key, creates or accepts the endpoint, imports the catalog, disconnects and refuses env-managed edits (scenario 19)", async () => {
    const connector = billingConnector("dodo");
    const adminDeps = {
      db,
      env: ENV,
      jobs: JOBS,
      appUrl: "https://rewards.example.com",
      canEdit: true,
    };
    const originalFetch = globalThis.fetch;
    const calls: Array<{ method: string; url: URL; body: unknown }> = [];
    const discount = {
      discount_id: "dsc_setup",
      code: "SETUP20",
      type: "percentage",
      amount: 2000,
      metadata: {},
    };
    const fake: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      const headers = new Headers(init?.headers);
      const call = {
        method: init?.method ?? "GET",
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      if (headers.get("authorization") !== "Bearer dodo_test_setup_key") {
        return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
      }
      if (url.pathname === "/me") {
        return Response.json({
          business_id: "bus_setup",
          business_name: "Setup Co",
          live_mode: false,
        });
      }
      if (url.pathname === "/webhooks" && call.method === "POST") {
        return Response.json({
          id: "whk_setup",
          url: (call.body as { url: string }).url,
          filter_types: (call.body as { filter_types: string[] }).filter_types,
          metadata: {},
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          description: "betterrewards billing",
        });
      }
      if (url.pathname === "/webhooks/whk_setup/secret") {
        return Response.json({ secret: "whsec_created_setup_secret" });
      }
      if (url.pathname === "/webhooks" && call.method === "GET") {
        return Response.json({ data: [], done: true, iterator: null });
      }
      if (url.pathname === "/products") {
        return Response.json({
          items: [
            {
              product_id: "pdt_setup",
              name: "Dodo Pro",
              is_recurring: false,
              metadata: {},
              tax_category: "digital_products",
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
              entitlements: [],
              price_detail: { type: "one_time_price", currency: "USD", price: 2500 },
            },
          ],
        });
      }
      if (url.pathname === "/discounts" && call.method === "POST") return Response.json(discount);
      if (url.pathname === "/discounts/code/MAP20")
        return Response.json({ ...discount, code: "MAP20" });
      if (url.pathname.startsWith("/discounts/code/")) {
        return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
      }
      if (url.pathname === "/discounts/dsc_mapped") {
        return Response.json({
          ...discount,
          discount_id: "dsc_mapped",
          code: "MAP20",
          restriction: undefined,
          restricted_to: ["pdt_setup"],
          subscription_cycles: 2,
        });
      }
      return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
    };
    globalThis.fetch = fake;
    try {
      const save = connector.admin.save;
      if (!save) throw new Error("dodo connector has no save");
      const badFetchOriginal = globalThis.fetch;
      globalThis.fetch = async () => new Response("{}", { status: 401 });
      await expect(
        save.run(adminDeps, { apiKey: "dodo_test_wrong_key" }, "usr_owner"),
      ).rejects.toMatchObject({ code: "invalid_key" });
      expect(await db.select().from(billingProviderConfigs)).toEqual([]);
      globalThis.fetch = badFetchOriginal;

      const saved = await save.run(
        adminDeps,
        { apiKey: "dodo_test_setup_key", mode: "sandbox" },
        "usr_owner",
      );
      expect(saved).toMatchObject({ ok: true, mode: "sandbox", webhook: "created" });
      expect(
        calls.some((call) => call.method === "POST" && call.url.pathname === "/webhooks"),
      ).toBe(true);
      expect(
        calls.find((call) => call.method === "POST" && call.url.pathname === "/webhooks")?.body,
      ).toMatchObject({
        url: "https://rewards.example.com/api/webhooks/billing/dodo",
        filter_types: expect.arrayContaining([
          "payment.succeeded",
          "refund.succeeded",
          "dispute.opened",
        ]),
      });
      expect(await connector.connection(db, ENV)).toMatchObject({
        connected: true,
        verified: true,
        mode: "sandbox",
      });
      const view = await connector.admin.view(adminDeps);
      expect(view).toMatchObject({
        connected: true,
        verified: true,
        mode: "sandbox",
        source: "database",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
        webhookEndpointManaged: true,
        webhookUrl: "https://rewards.example.com/api/webhooks/billing/dodo",
        catalog: [expect.objectContaining({ id: "pdt_setup", name: "Dodo Pro" })],
      });
      expect(JSON.stringify(view)).not.toContain("whsec_created_setup_secret");
      expect(JSON.stringify(view)).not.toContain("dodo_test_setup_key");
      expect(await connector.admin.test?.(adminDeps)).toMatchObject({
        ok: true,
        businessId: "bus_setup",
        liveMode: false,
      });
      expect(await importDodoCatalogForDeps({ db, env: ENV }, "usr_owner")).toEqual({
        products: 1,
        prices: 1,
      });
      expect(await db.select().from(webPrices)).toHaveLength(1);
      expect((await db.select().from(webProducts))[0]).toMatchObject({
        id: "pdt_setup",
        name: "Dodo Pro",
      });

      await connector.admin.disconnect?.(adminDeps, "usr_owner");
      expect(await connector.admin.view(adminDeps)).toMatchObject({
        connected: false,
        source: "none",
        apiKeyConfigured: false,
        webhookSecretConfigured: false,
      });

      // Manual signing-secret fallback stores the key and pasted secret without an endpoint.
      const manual = await save.run(
        adminDeps,
        { apiKey: "dodo_test_setup_key", webhookSecret: "whsec_manual_secret" },
        "usr_owner",
      );
      expect(manual).toMatchObject({ ok: true, webhook: "manual" });
      expect(await connector.admin.view(adminDeps)).toMatchObject({
        connected: true,
        source: "database",
        webhookSecretConfigured: true,
        webhookEndpointManaged: false,
      });

      // Environment-managed creds override and refuse edits/removal.
      const managedEnv = {
        ...ENV,
        DODO_API_KEY: "dodo_test_env_key",
        DODO_WEBHOOK_SECRET: "whsec_env_secret",
      };
      const managedDeps = { ...adminDeps, env: managedEnv };
      expect(await connector.admin.view(managedDeps)).toMatchObject({
        source: "environment",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
      });
      await expect(
        save.run(managedDeps, { apiKey: "dodo_test_new_key" }, "usr_owner"),
      ).rejects.toMatchObject({ code: "managed_by_environment" });
      await expect(connector.admin.disconnect?.(managedDeps, "usr_owner")).rejects.toMatchObject({
        code: "managed_by_environment",
      });

      // Promotion-code issuer is available with saved credentials.
      expect(await connector.promotionCodes?.({ db, env: ENV })).not.toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("creates, toggles, checks and maps provider promotion codes from program coupon templates (scenario 20)", async () => {
    await seedConnection();
    const providerDiscounts = new Map<string, Record<string, unknown>>();
    const calls: Array<{ method: string; url: URL; body: unknown }> = [];
    const fake: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      if (method === "POST" && url.pathname === "/discounts") {
        const id = `dsc_${providerDiscounts.size + 1}`;
        const created = {
          discount_id: id,
          type: "percentage",
          code: (body as { code: string }).code,
          amount: (body as { amount: number }).amount,
          name: (body as { name?: string }).name,
          restricted_to: (body as { restricted_to?: string[] }).restricted_to ?? [],
          subscription_cycles:
            (body as { subscription_cycles?: number }).subscription_cycles ?? null,
          expires_at: null,
          starts_at: null,
          times_used: 0,
          metadata: (body as { metadata?: Record<string, unknown> }).metadata ?? {},
        };
        providerDiscounts.set(id, created);
        return Response.json(created);
      }
      if (method === "GET" && url.pathname.startsWith("/discounts/code/")) {
        const code = decodeURIComponent(url.pathname.slice("/discounts/code/".length));
        const found = [...providerDiscounts.values()].find((discount) => discount.code === code);
        return found
          ? Response.json(found)
          : new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      }
      if (url.pathname.startsWith("/discounts/") && url.pathname !== "/discounts") {
        const id = decodeURIComponent(url.pathname.slice("/discounts/".length));
        if (method === "PATCH") {
          const updated: Record<string, unknown> = Object.assign(
            {},
            providerDiscounts.get(id),
            body,
          );
          providerDiscounts.set(id, updated);
          return Response.json(updated);
        }
        const found = providerDiscounts.get(id);
        return found
          ? Response.json(found)
          : new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      }
      return new Response(JSON.stringify({ message: "unexpected" }), { status: 500 });
    };
    const client = createDodoClient({ apiKey: "dodo_test_key", fetch: fake });
    const issuer = createDodoPromotionCodeIssuer(client, () => new Date("2026-06-10T08:00:00Z"));

    const programId = await createProgramForTest(
      db,
      {
        name: "Dodo Discounts",
        destinationUrl: "https://saas.example.com/",
        webProductIds: ["prod_pro"],
        discount: { bps: 1500, duration: "once", months: null },
      },
      { promotions: issuer },
    );
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    const couponId = program?.couponId ?? "";
    expect(couponId).toMatch(/^brc1_/);
    expect(decodeCouponTemplate(couponId)).toEqual({
      name: "Dodo Discounts",
      percentOff: 15,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: ["prod_pro"],
    });

    const partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Dodo Code Partner", email: "code@example.com" },
      { promotions: issuer },
    );
    const [row] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, partnerId));
    expect(row).toMatchObject({ origin: "created", couponId, active: true });
    expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({
      type: "percentage",
      amount: 1500,
      code: row?.code,
      restricted_to: ["prod_pro"],
      subscription_cycles: 1,
    });
    expect(await isCodeAvailable(db, issuer, row!.code)).toBe(false);
    expect(await isCodeAvailable(db, issuer, "NEWCODE")).toBe(true);

    await syncPromotionCode(db, issuer, row!, false);
    expect(providerDiscounts.get(row!.externalId)?.expires_at).toBe("1970-01-01T00:00:00.000Z");
    expect(
      (await db.select().from(promotionCodes).where(eq(promotionCodes.id, row!.id)))[0]?.active,
    ).toBe(false);
    await syncPromotionCode(db, issuer, row!, true);
    expect(providerDiscounts.get(row!.externalId)?.expires_at).toBeNull();
    expect(
      (await db.select().from(promotionCodes).where(eq(promotionCodes.id, row!.id)))[0]?.active,
    ).toBe(true);

    // Map an existing provider discount code to a partner: its coupon template is rebuilt.
    providerDiscounts.set("dsc_existing", {
      discount_id: "dsc_existing",
      type: "percentage",
      code: "EXIST25",
      amount: 2500,
      name: "Existing 25%",
      restricted_to: ["prod_pro"],
      subscription_cycles: 4,
      expires_at: null,
      starts_at: null,
      times_used: 0,
      metadata: {},
    });
    const mappedPartner = await createPartnerForTest(db, programId, {
      name: "Mapped Partner",
      email: "mapped@example.com",
    });
    await mapPromotionCode(db, issuer, mappedPartner, "dsc_existing", "usr_owner");
    const [mapped] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, mappedPartner));
    expect(mapped).toMatchObject({
      origin: "mapped",
      externalId: "dsc_existing",
      code: "EXIST25",
    });
    expect(decodeCouponTemplate(mapped!.couponId)).toEqual({
      name: "Existing 25%",
      percentOff: 25,
      duration: "repeating",
      durationInMonths: 4,
      appliesToProducts: ["prod_pro"],
    });
  });
});
