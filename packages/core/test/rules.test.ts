import { describe, expect, it } from "vitest";
import {
  calculateCommission,
  calculateCommissionableRevenue,
  type CommissionRule,
  type ProgramTerms,
  resolveCommissionRule,
  validateCommissionRule,
} from "../src/index";

const program: ProgramTerms = {
  rate: { type: "percent", bps: 2000 },
  duration: { kind: "first_payment" },
  holdDays: 30,
  attributionWindowDays: 30,
  eligibleStripeProductIds: [],
};

describe("calculateCommission (percent)", () => {
  it("floors percentage commissions in basis points", () => {
    expect(calculateCommission({ type: "percent", bps: 2500 }, 10_000, "usd")).toMatchObject({
      amount: 2500,
    });
  });

  it("floors fractional minor units", () => {
    expect(calculateCommission({ type: "percent", bps: 3333 }, 999, "usd")).toMatchObject({
      amount: 332,
    });
  });

  it("returns zero with a reason for non-positive revenue", () => {
    expect(calculateCommission({ type: "percent", bps: 3000 }, 0, "usd")).toMatchObject({
      amount: 0,
      skipReason: "no_commissionable_revenue",
    });
  });
});

describe("calculateCommission (flat)", () => {
  it("pays the flat amount once per payment in the same currency", () => {
    expect(
      calculateCommission({ type: "flat", amount: 1500, currency: "usd" }, 10_000, "USD"),
    ).toMatchObject({ amount: 1500 });
  });

  it("pays a flat amount in its own currency, whatever the payment's (nothing is converted)", () => {
    expect(
      calculateCommission({ type: "flat", amount: 1500, currency: "usd" }, 10_000, "eur"),
    ).toMatchObject({ amount: 1500, currency: "usd" });
  });

  it("earns nothing when there is no commissionable revenue", () => {
    expect(
      calculateCommission({ type: "flat", amount: 1500, currency: "usd" }, 0, "usd"),
    ).toMatchObject({
      amount: 0,
      skipReason: "no_commissionable_revenue",
    });
  });
});

describe("calculateCommissionableRevenue", () => {
  it("sums eligible line items net of tax", () => {
    expect(
      calculateCommissionableRevenue(
        [
          { amount: 8_000, taxAmount: 800, stripeProductId: "prod_pro" },
          { amount: 2_000, taxAmount: 0, stripeProductId: "prod_basic" },
        ],
        [],
      ),
    ).toBe(9_200);
  });

  it("nets credit lines against charges: a proration earns on what it charges", () => {
    // Upgrade mid-period from $50 to $100: $25.00 back for unused time, $50.00 for the rest.
    expect(
      calculateCommissionableRevenue(
        [
          { amount: -2_500, taxAmount: 0, stripeProductId: "prod_pro" },
          { amount: 5_000, taxAmount: 0, stripeProductId: "prod_pro" },
        ],
        [],
      ),
    ).toBe(2_500);
    // A downgrade's credit is larger than its charge: nothing to earn on.
    expect(
      calculateCommissionableRevenue(
        [
          { amount: -5_000, taxAmount: 0, stripeProductId: "prod_pro" },
          { amount: 2_500, taxAmount: 0, stripeProductId: "prod_basic" },
        ],
        [],
      ),
    ).toBe(0);
    // A credit for a product the program does not cover does not reduce what it does.
    expect(
      calculateCommissionableRevenue(
        [
          { amount: -2_500, taxAmount: 0, stripeProductId: "prod_other" },
          { amount: 5_000, taxAmount: 0, stripeProductId: "prod_pro" },
        ],
        ["prod_pro"],
      ),
    ).toBe(5_000);
  });

  it("only counts the program's eligible Stripe products when a filter is set", () => {
    expect(
      calculateCommissionableRevenue(
        [
          { amount: 8_000, taxAmount: 0, stripeProductId: "prod_pro" },
          { amount: 4_000, taxAmount: 0, stripeProductId: "prod_other" },
        ],
        ["prod_pro"],
      ),
    ).toBe(8_000);
  });

  it("keeps lines without a Stripe product id (checkout fallback lines)", () => {
    expect(
      calculateCommissionableRevenue([{ amount: 10_000, taxAmount: 1_000 }], ["prod_pro"]),
    ).toBe(9_000);
  });

  it("never lets a line go negative", () => {
    expect(calculateCommissionableRevenue([{ amount: 100, taxAmount: 300 }], [])).toBe(0);
  });
});

describe("resolveCommissionRule", () => {
  it("uses the program terms when the partner has no override", () => {
    expect(resolveCommissionRule(program)).toEqual({
      rate: { type: "percent", bps: 2000 },
      duration: { kind: "first_payment" },
      holdDays: 30,
    });
  });

  it("applies each overridden field and keeps the rest", () => {
    expect(
      resolveCommissionRule(program, {
        rate: { type: "flat", amount: 5000, currency: "usd" },
        holdDays: 14,
      }),
    ).toEqual({
      rate: { type: "flat", amount: 5000, currency: "usd" },
      duration: { kind: "first_payment" },
      holdDays: 14,
    });
  });

  it("treats a 0% override as zero, not as 'inherit'", () => {
    expect(resolveCommissionRule(program, { rate: { type: "percent", bps: 0 } }).rate).toEqual({
      type: "percent",
      bps: 0,
    });
  });
});

describe("validateCommissionRule", () => {
  const valid: CommissionRule = {
    rate: { type: "percent", bps: 2500 },
    duration: { kind: "fixed_months", months: 12 },
    holdDays: 30,
  };

  it("accepts a valid rule", () => {
    expect(validateCommissionRule(valid)).toEqual([]);
  });

  it("reports out-of-range values", () => {
    expect(
      validateCommissionRule({
        rate: { type: "percent", bps: 10_001 },
        duration: { kind: "fixed_months", months: 0 },
        holdDays: -1,
      }).map((issue) => issue.path),
    ).toEqual(["rate.bps", "duration.months", "holdDays"]);
  });

  it("requires a positive integer flat amount and an ISO currency", () => {
    expect(
      validateCommissionRule({
        ...valid,
        rate: { type: "flat", amount: 10.5, currency: "dollars" },
      }).map((issue) => issue.path),
    ).toEqual(["rate.amount", "rate.currency"]);
  });
});
