import { describe, expect, it } from "vitest";
import { couponPeriods } from "~/server/billing/providers/waffo/promotion-codes";

const PRODUCTS = [
  { id: "month", billingPeriod: "monthly" },
  { id: "quarter", billingPeriod: "quarterly" },
  { id: "year", billingPeriod: "yearly" },
  { id: "once", billingPeriod: null },
];

describe("a program's discount months in Waffo billing periods", () => {
  it.each([
    [12, ["month"], 12],
    [12, ["quarter"], 4],
    [12, ["year"], 1],
    [6, ["year"], 1],
    [18, ["year"], 2],
    // A mix gets the longest: no plan gets less than promised.
    [12, ["month", "year"], 12],
    [12, [], 12],
    // One-time products have no periods.
    [3, ["once"], 3],
  ])("%i months on %j is %i periods", (months, products, periods) => {
    expect(couponPeriods(months, PRODUCTS, products)).toBe(periods);
  });
});
