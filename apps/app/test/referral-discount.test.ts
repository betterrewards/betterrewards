import { describe, expect, it } from "vitest";
import {
  appleSubscriptionPeriod,
  appStoreOfferPlan,
  couponTermsForMonths,
  describeDiscountForPeriods,
  discountedPeriods,
  discountMonths,
  googlePlayOfferPlan,
  periodMonths,
  stripePeriod,
} from "~/lib/referral-discount";
import { AppStoreConnectApiError } from "@betterrewards/apple-iap";
import { GooglePlayApiError } from "@betterrewards/google-play";
import { pickPricePoint } from "~/server/billing/providers/apple-iap/store";
import { googlePlayOfferId } from "~/server/billing/providers/google-play/store";
import { classifyStoreError } from "~/server/billing/store";

const months = (n: number) =>
  n === 1
    ? { duration: "once" as const, months: null }
    : { duration: "repeating" as const, months: n };

describe("one discount, applied per billing period", () => {
  it("reads the discount's length and turns months into Stripe coupon terms", () => {
    expect(discountMonths(months(1))).toBe(1);
    expect(discountMonths(months(3))).toBe(3);
    expect(discountMonths({ duration: "forever", months: null })).toBeNull();
    expect(couponTermsForMonths(1)).toEqual({ duration: "once", months: null });
    expect(couponTermsForMonths(3)).toEqual({ duration: "repeating", months: 3 });
  });

  it("measures billing periods from Stripe, App Store and Play", () => {
    expect(stripePeriod("month", 1)).toBe("P1M");
    expect(stripePeriod("year", 1)).toBe("P1Y");
    expect(stripePeriod("week", 2)).toBe("P2W");
    expect(stripePeriod(null, null)).toBeNull();
    expect(appleSubscriptionPeriod("ONE_YEAR")).toBe("P1Y");
    expect(appleSubscriptionPeriod("THREE_MONTHS")).toBe("P3M");
    expect(appleSubscriptionPeriod("UNKNOWN")).toBeNull();
    expect(periodMonths("P1Y")).toBe(12);
    expect(periodMonths("P3M")).toBe(3);
    expect(periodMonths("P1W")).toBeCloseTo(12 / 52);
    expect(periodMonths("bogus")).toBeNull();
  });

  it("discounts the billing periods that start within the months, like a Stripe repeating coupon", () => {
    expect(discountedPeriods(3, "P1M")).toBe(3);
    expect(discountedPeriods(3, "P1Y")).toBe(1);
    expect(discountedPeriods(12, "P1Y")).toBe(1);
    expect(discountedPeriods(4, "P3M")).toBe(2);
    expect(discountedPeriods(1, "P1W")).toBe(5);
  });

  it("plans a Google Play offer phase in the base plan's own period", () => {
    expect(googlePlayOfferPlan(months(3), "P1M")).toEqual({
      ok: true,
      periods: 3,
      duration: "P1M",
    });
    // A yearly base plan cannot take a monthly phase: the discount covers its first year.
    expect(googlePlayOfferPlan(months(3), "P1Y")).toEqual({
      ok: true,
      periods: 1,
      duration: "P1Y",
    });
    expect(googlePlayOfferPlan(months(12), "P1W")).toEqual({
      ok: true,
      periods: 52,
      duration: "P1W",
    });
    expect(googlePlayOfferPlan({ duration: "forever", months: null }, "P1M")).toEqual({
      ok: false,
      reason: "discount_forever",
    });
    expect(googlePlayOfferPlan(months(3), null)).toEqual({
      ok: false,
      reason: "unsupported_period",
    });
  });

  it("plans an App Store Pay As You Go introductory offer within Apple's limits", () => {
    expect(appStoreOfferPlan(months(12), "P1M")).toEqual({
      ok: true,
      periods: 12,
      duration: "ONE_MONTH",
    });
    expect(appStoreOfferPlan(months(3), "P1Y")).toEqual({
      ok: true,
      periods: 1,
      duration: "ONE_YEAR",
    });
    expect(appStoreOfferPlan(months(12), "P6M")).toEqual({
      ok: true,
      periods: 2,
      duration: "SIX_MONTHS",
    });
    // Three months of a weekly plan is 13 weeks, over Apple's 12 periods.
    expect(appStoreOfferPlan(months(3), "P1W")).toEqual({ ok: false, reason: "too_many_periods" });
    expect(appStoreOfferPlan(months(1), "P1W")).toEqual({
      ok: true,
      periods: 5,
      duration: "ONE_WEEK",
    });
    expect(appStoreOfferPlan(months(3), "P2W")).toEqual({
      ok: false,
      reason: "unsupported_period",
    });
  });

  it("words the discount per billing period", () => {
    const twenty = { percentOff: 20, ...months(3) };
    expect(describeDiscountForPeriods(twenty, "en", ["P1M"])).toBe("20% off your first 3 months");
    expect(describeDiscountForPeriods(twenty, "en", ["P1Y"])).toBe("20% off your first year");
    expect(describeDiscountForPeriods(twenty, "en", ["P1Y", "P1M", null])).toBe(
      "20% off: first 3 months monthly, first year yearly",
    );
    expect(describeDiscountForPeriods(twenty, "zh", ["P1M", "P1Y"])).toBe(
      "8 折：月付前 3 个月，年付首年",
    );
    expect(describeDiscountForPeriods(twenty, "zh", ["P1Y"])).toBe("首年 8 折");
    // Unknown periods fall back to the plain wording.
    expect(describeDiscountForPeriods(twenty, "en", [])).toBe("20% off your first 3 months");
  });
});

describe("store offer helpers", () => {
  it("names Play offers within Play's rules", () => {
    expect(googlePlayOfferId("launch", 2000, 3)).toBe("br-launch-2000-3");
    const long = googlePlayOfferId("a".repeat(63), 1250, 12);
    expect(long.length).toBeLessThanOrEqual(63);
    expect(long).toMatch(/^br-a+-1250-12$/);
  });

  it("picks the highest App Store price point at or below the discounted price", () => {
    const points = [
      { id: "p6", customerPrice: "6.99" },
      { id: "p7", customerPrice: "7.99" },
      { id: "p8", customerPrice: "8.49" },
      { id: "p10", customerPrice: "9.99" },
    ];
    expect(pickPricePoint(points, 9.99, 9.99 * 0.8)).toEqual({ id: "p7", price: 7.99 });
    // Never the regular price itself, even for a tiny discount.
    expect(pickPricePoint(points, 9.99, 9.99 * 0.999)?.id).toBe("p8");
    expect(pickPricePoint(points, 6.99, 6.99 * 0.5)).toBeNull();
  });

  it("names why a store refused, from its answer", () => {
    expect(
      classifyStoreError(new GooglePlayApiError(403, "The caller does not have permission")),
    ).toBe("permission");
    expect(
      classifyStoreError(
        new AppStoreConnectApiError(409, [
          {
            code: "ENTITY_ERROR.ATTRIBUTE.INVALID",
            detail: "Provided offer duration is not supported for this subscription.",
          },
        ]),
      ),
    ).toBe("duration_unsupported");
    expect(classifyStoreError(new AppStoreConnectApiError(401, []))).toBe("permission");
    expect(classifyStoreError(new GooglePlayApiError(429, "Too many requests"))).toBe(
      "rate_limited",
    );
    expect(classifyStoreError(new GooglePlayApiError(503, "Backend error"))).toBe(
      "store_unavailable",
    );
    expect(classifyStoreError(new GooglePlayApiError(400, "Region code ET is not billable"))).toBe(
      "invalid_request",
    );
    expect(classifyStoreError(new Error("socket hang up"))).toBe("unknown");
  });
});
