import { describe, expect, it } from "vitest";
import {
  calculateCommission,
  calculateCommissionableRevenue,
  type CommissionRule,
  layerOverrides,
  type ProgramTerms,
  resolveCommissionRule,
  validateCommissionRule,
} from "../src/index";

const program: ProgramTerms = {
  rate: { type: "percent", bps: 2000 },
  duration: { kind: "first_payment" },
  holdDays: 30,
  attributionWindowDays: 30,
  eligibleProductIds: [],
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
          { amount: 8_000, taxAmount: 800, productId: "prod_pro" },
          { amount: 2_000, taxAmount: 0, productId: "prod_basic" },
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
          { amount: -2_500, taxAmount: 0, productId: "prod_pro" },
          { amount: 5_000, taxAmount: 0, productId: "prod_pro" },
        ],
        [],
      ),
    ).toBe(2_500);
    // A downgrade's credit is larger than its charge: nothing to earn on.
    expect(
      calculateCommissionableRevenue(
        [
          { amount: -5_000, taxAmount: 0, productId: "prod_pro" },
          { amount: 2_500, taxAmount: 0, productId: "prod_basic" },
        ],
        [],
      ),
    ).toBe(0);
    // A credit for a product the program does not cover does not reduce what it does.
    expect(
      calculateCommissionableRevenue(
        [
          { amount: -2_500, taxAmount: 0, productId: "prod_other" },
          { amount: 5_000, taxAmount: 0, productId: "prod_pro" },
        ],
        ["prod_pro"],
      ),
    ).toBe(5_000);
  });

  it("only counts the program's eligible Stripe products when a filter is set", () => {
    expect(
      calculateCommissionableRevenue(
        [
          { amount: 8_000, taxAmount: 0, productId: "prod_pro" },
          { amount: 4_000, taxAmount: 0, productId: "prod_other" },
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

describe("layerOverrides", () => {
  const group = {
    rate: { type: "percent" as const, bps: 3000 },
    duration: { kind: "lifetime" as const },
    holdDays: 14,
  };

  it("returns null when neither layer sets anything", () => {
    expect(layerOverrides(null, null)).toBeNull();
    expect(layerOverrides(undefined, undefined)).toBeNull();
    expect(layerOverrides({}, {})).toBeNull();
    expect(layerOverrides(group, null)).toEqual(group);
  });

  it("lets the partner's 0% beat the group's rate", () => {
    expect(layerOverrides(group, { rate: { type: "percent", bps: 0 } })?.rate).toEqual({
      type: "percent",
      bps: 0,
    });
  });

  it("keeps the group rate with the partner's own duration", () => {
    const layered = layerOverrides(group, { duration: { kind: "fixed_months", months: 6 } });
    expect(layered).toEqual({
      rate: { type: "percent", bps: 3000 },
      duration: { kind: "fixed_months", months: 6 },
      holdDays: 14,
    });
    // And over the program, each field comes from its winning layer.
    expect(resolveCommissionRule(program, layered)).toEqual({
      rate: { type: "percent", bps: 3000 },
      duration: { kind: "fixed_months", months: 6 },
      holdDays: 14,
    });
  });

  it("supports a group with only hold days, and a partner's 0 days", () => {
    expect(layerOverrides({ holdDays: 7 }, null)).toEqual({ holdDays: 7 });
    expect(layerOverrides(group, { holdDays: 0 })?.holdDays).toBe(0);
  });

  it("replaces a flat rate whole, never mixing percent and flat", () => {
    const flatGroup = { rate: { type: "flat" as const, amount: 5000, currency: "jpy" } };
    expect(layerOverrides(flatGroup, { rate: { type: "percent", bps: 1000 } })?.rate).toEqual({
      type: "percent",
      bps: 1000,
    });
    expect(
      layerOverrides(group, { rate: { type: "flat", amount: 1500, currency: "jpy" } })?.rate,
    ).toEqual({ type: "flat", amount: 1500, currency: "jpy" });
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
