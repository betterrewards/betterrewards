import { describe, expect, it } from "vitest";
import {
  FALLBACK_ESTIMATE_PRICE,
  pickDefaultEstimatePrice,
  type PriceCandidate,
} from "../../src/server/services/typical-price";

const makePrice = (overrides: Partial<PriceCandidate> = {}): PriceCandidate => ({
  productId: "prod_a",
  currency: "usd",
  unitAmount: 4_900,
  recurringInterval: "month",
  recurringIntervalCount: 1,
  active: true,
  ...overrides,
});

describe("pickDefaultEstimatePrice", () => {
  it("falls back to $50 USD when no active positive prices exist", () => {
    expect(pickDefaultEstimatePrice([])).toEqual(FALLBACK_ESTIMATE_PRICE);
    expect(pickDefaultEstimatePrice([makePrice({ active: false })])).toEqual(
      FALLBACK_ESTIMATE_PRICE,
    );
    expect(pickDefaultEstimatePrice([makePrice({ unitAmount: 0 })])).toEqual(
      FALLBACK_ESTIMATE_PRICE,
    );
  });

  it("prefers active monthly prices scoped to eligible products", () => {
    const prices: PriceCandidate[] = [
      makePrice({ productId: "prod_pro", unitAmount: 4_900, recurringInterval: "month" }),
      makePrice({ productId: "prod_pro", unitAmount: 49_000, recurringInterval: "year" }),
      makePrice({ productId: "prod_teams", unitAmount: 9_900, recurringInterval: "month" }),
    ];

    expect(pickDefaultEstimatePrice(prices, ["prod_pro"])).toEqual({
      amountMajor: 49,
      currency: "usd",
    });
    expect(pickDefaultEstimatePrice(prices, ["prod_teams"])).toEqual({
      amountMajor: 99,
      currency: "usd",
    });
  });

  it("picks the upper median for even-sized catalogs and the middle tier for odd ones", () => {
    const twoTiers: PriceCandidate[] = [
      makePrice({ productId: "prod_std", unitAmount: 990, recurringInterval: "month" }),
      makePrice({ productId: "prod_pro", unitAmount: 1_990, recurringInterval: "month" }),
    ];
    expect(pickDefaultEstimatePrice(twoTiers)).toEqual({
      amountMajor: 20,
      currency: "usd",
    });

    const threeTiers: PriceCandidate[] = [
      ...twoTiers,
      makePrice({ productId: "prod_ent", unitAmount: 29_900, recurringInterval: "month" }),
    ];
    expect(pickDefaultEstimatePrice(threeTiers)).toEqual({
      amountMajor: 20,
      currency: "usd",
    });
  });

  it("handles non-USD currencies and zero-decimal currencies cleanly", () => {
    const prices: PriceCandidate[] = [
      makePrice({ currency: "jpy", unitAmount: 3_000, recurringInterval: "month" }),
      makePrice({ currency: "jpy", unitAmount: 5_000, recurringInterval: "month" }),
    ];
    expect(pickDefaultEstimatePrice(prices)).toEqual({
      amountMajor: 5000,
      currency: "jpy",
    });
  });

  it("normalizes multi-month intervals to a monthly amount", () => {
    const prices: PriceCandidate[] = [
      makePrice({ unitAmount: 15_000, recurringInterval: "month", recurringIntervalCount: 3 }),
    ];
    expect(pickDefaultEstimatePrice(prices)).toEqual({
      amountMajor: 50,
      currency: "usd",
    });
  });
});
