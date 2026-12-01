import { describe, expect, it } from "vitest";
import { classifyStripeEventType, planEarning, type ProgramTerms } from "../src/index";

const now = new Date("2026-06-15T00:00:00.000Z");

const program: ProgramTerms = {
  rate: { type: "percent", bps: 2000 },
  duration: { kind: "fixed_months", months: 12 },
  holdDays: 30,
  attributionWindowDays: 30,
  eligibleStripeProductIds: ["prod_pro"],
};

const payment = {
  paymentKey: "pi_1",
  currency: "usd",
  occurredAt: now,
  lineItems: [
    { amount: 10_000, taxAmount: 1_000, stripeProductId: "prod_pro" },
    { amount: 5_000, taxAmount: 0, stripeProductId: "prod_addon" },
  ],
};

describe("planEarning", () => {
  it("creates a pending earning from eligible revenue with the program rule", () => {
    const plan = planEarning({
      payment,
      partnerId: "ptr_1",
      partnerStatus: "approved",
      referralId: "ref_1",
      firstEarnedAt: undefined,
      program,
      override: null,
      now,
    });
    expect(plan.action).toBe("earn");
    if (plan.action !== "earn") return;
    expect(plan.entry).toMatchObject({
      kind: "earning",
      amount: 1_800, // 20% of (10_000 - 1_000); the add-on is not eligible
      currency: "usd",
      paymentKey: "pi_1",
      state: "pending",
    });
    expect(plan.commissionableRevenue).toBe(9_000);
    expect(plan.entry.availableAt.toISOString()).toBe("2026-07-15T00:00:00.000Z");
  });

  it("applies the partner override", () => {
    const plan = planEarning({
      payment,
      partnerId: "ptr_1",
      partnerStatus: "approved",
      referralId: "ref_1",
      firstEarnedAt: undefined,
      program,
      override: { rate: { type: "flat", amount: 4_000, currency: "usd" }, holdDays: 0 },
      now,
    });
    expect(plan.action === "earn" && plan.entry.amount).toBe(4_000);
    expect(plan.action === "earn" && plan.entry.availableAt).toEqual(now);
  });

  it("keeps earning on renewals inside the commission duration", () => {
    const plan = planEarning({
      payment: { ...payment, paymentKey: "pi_2" },
      partnerId: "ptr_1",
      partnerStatus: "suspended",
      referralId: "ref_1",
      firstEarnedAt: new Date("2026-01-15T00:00:00.000Z"),
      program,
      override: null,
      now,
    });
    expect(plan.action).toBe("earn");
  });

  it("skips renewals after the commission duration", () => {
    expect(
      planEarning({
        payment,
        partnerId: "ptr_1",
        partnerStatus: "approved",
        referralId: "ref_1",
        firstEarnedAt: new Date("2025-06-15T00:00:00.000Z"),
        program,
        override: null,
        now,
      }),
    ).toEqual({ action: "skip", reason: "fixed_duration_elapsed" });
  });

  it("skips partners who can no longer earn", () => {
    expect(
      planEarning({
        payment,
        partnerId: "ptr_1",
        partnerStatus: "rejected",
        referralId: "ref_1",
        firstEarnedAt: undefined,
        program,
        override: null,
        now,
      }),
    ).toEqual({ action: "skip", reason: "partner_cannot_earn" });
  });

  it("skips when nothing is commissionable", () => {
    expect(
      planEarning({
        payment: {
          ...payment,
          lineItems: [{ amount: 5_000, taxAmount: 0, stripeProductId: "prod_addon" }],
        },
        partnerId: "ptr_1",
        partnerStatus: "approved",
        referralId: "ref_1",
        firstEarnedAt: undefined,
        program,
        override: null,
        now,
      }),
    ).toEqual({ action: "skip", reason: "no_commissionable_revenue" });
  });

  it("skips a 0% rule instead of writing a zero entry", () => {
    expect(
      planEarning({
        payment,
        partnerId: "ptr_1",
        partnerStatus: "approved",
        referralId: "ref_1",
        firstEarnedAt: undefined,
        program,
        override: { rate: { type: "percent", bps: 0 } },
        now,
      }),
    ).toEqual({ action: "skip", reason: "zero_commission" });
  });
});

describe("classifyStripeEventType", () => {
  it("maps the events the instance handles", () => {
    expect(classifyStripeEventType("checkout.session.completed")).toBe("checkout_completed");
    expect(classifyStripeEventType("checkout.session.async_payment_succeeded")).toBe(
      "checkout_completed",
    );
    expect(classifyStripeEventType("invoice.paid")).toBe("invoice_paid");
    expect(classifyStripeEventType("payment_intent.succeeded")).toBe("payment_intent_succeeded");
    expect(classifyStripeEventType("charge.refunded")).toBe("charge_refunded");
    expect(classifyStripeEventType("charge.dispute.created")).toBe("dispute_created");
    expect(classifyStripeEventType("charge.dispute.closed")).toBe("dispute_closed");
    expect(classifyStripeEventType("customer.subscription.updated")).toBe("subscription_updated");
    expect(classifyStripeEventType("customer.subscription.deleted")).toBe("subscription_deleted");
  });

  it("ignores everything else", () => {
    expect(classifyStripeEventType("payment_intent.created")).toBe("ignored");
  });
});
