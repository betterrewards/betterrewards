// A program's customer discount: one percentage, for the first N months (at most a year). How
// it reaches each store follows from the billing period of the product it applies to:
//
// - Stripe: one coupon, `repeating` for N months (`once` for 1). Stripe discounts every invoice
//   dated within those months, so a monthly price gets N discounted months and a yearly price its
//   first year.
// - App Store: a Pay As You Go introductory offer on the program's referral product, one billing
//   period at a time for the periods that start within the N months.
// - Google Play: a developer-determined offer whose single phase repeats the base plan's billing
//   period for the periods that start within the N months.
//
// The app link page and the admin preview word it from the same numbers.

export type ReferralDiscount = {
  /** e.g. 20 for 20% off. */
  percentOff: number;
  duration: "once" | "forever" | "repeating";
  /** For "repeating": how many months. */
  months: number | null;
};

/** New programs give a discount for at most a year; commissions may run longer. */
export const MAX_DISCOUNT_MONTHS = 12;
/** Google Play rejects a discounted phase that repeats more often than this. */
export const GOOGLE_PLAY_MAX_RECURRENCE = 52;
/** App Store Pay As You Go introductory offers last at most 12 periods and at most a year. */
export const APP_STORE_MAX_PERIODS = 12;

/**
 * How many months a discount lasts: 1 for "once", N for "repeating", null for "forever" (only
 * programs created before the one-year limit have it).
 */
export function discountMonths(discount: Pick<ReferralDiscount, "duration" | "months">) {
  if (discount.duration === "forever") return null;
  if (discount.duration === "once") return 1;
  return discount.months ?? 1;
}

/** Stripe coupon terms for a discount of `months` months. */
export function couponTermsForMonths(months: number): {
  duration: "once" | "repeating";
  months: number | null;
} {
  return months <= 1 ? { duration: "once", months: null } : { duration: "repeating", months };
}

/** An ISO 8601 billing period (`P1W`, `P1M`, `P3M`, `P1Y`…) as a count and a unit. */
const UNITS = ["D", "W", "M", "Y"] as const;

export function parseBillingPeriod(
  period: string | null | undefined,
): { count: number; unit: (typeof UNITS)[number] } | null {
  const match = period?.match(/^P(\d+)([DWMY])$/);
  const unit = UNITS.find((candidate) => candidate === match?.[2]);
  const count = Number(match?.[1]);
  return unit && count > 0 ? { count, unit } : null;
}

/** A billing period's length in months (weeks and days as fractions of a year). */
export function periodMonths(period: string | null | undefined): number | null {
  const parsed = parseBillingPeriod(period);
  if (!parsed) return null;
  if (parsed.unit === "Y") return parsed.count * 12;
  if (parsed.unit === "M") return parsed.count;
  if (parsed.unit === "W") return (parsed.count * 12) / 52;
  return (parsed.count * 12) / 365;
}

/** ISO 8601 period for Stripe's `recurring.interval` / `interval_count`. */
export function stripePeriod(interval: string | null, intervalCount: number | null): string | null {
  const unit = { day: "D", week: "W", month: "M", year: "Y" }[interval ?? ""];
  return unit ? `P${intervalCount ?? 1}${unit}` : null;
}

/**
 * How many billing periods of `period` start within the first `months` months: the payments a
 * Stripe `repeating` coupon discounts, and so the periods the stores discount too.
 */
export function discountedPeriods(months: number, period: string | null | undefined) {
  const length = periodMonths(period);
  if (!length) return null;
  return Math.max(1, Math.ceil(months / length - 1e-9));
}

export type StoreOfferPlan<Duration extends string = string> =
  | { ok: true; periods: number; duration: Duration }
  | {
      ok: false;
      reason: "discount_forever" | "unsupported_period" | "too_many_periods";
    };

/** App Store introductory offer durations that match a subscription period. */
export type AppleOfferDuration =
  | "ONE_WEEK"
  | "ONE_MONTH"
  | "TWO_MONTHS"
  | "THREE_MONTHS"
  | "SIX_MONTHS"
  | "ONE_YEAR";

/** Google Play: one phase of the base plan's own period, repeated `periods` times. */
export function googlePlayOfferPlan(
  discount: Pick<ReferralDiscount, "duration" | "months">,
  billingPeriod: string | null,
): StoreOfferPlan {
  const months = discountMonths(discount);
  if (months === null) return { ok: false, reason: "discount_forever" };
  const periods = discountedPeriods(months, billingPeriod);
  if (!periods || !billingPeriod) return { ok: false, reason: "unsupported_period" };
  if (periods > GOOGLE_PLAY_MAX_RECURRENCE) return { ok: false, reason: "too_many_periods" };
  return { ok: true, periods, duration: billingPeriod };
}

const APPLE_DURATIONS: Record<string, AppleOfferDuration> = {
  P1W: "ONE_WEEK",
  P1M: "ONE_MONTH",
  P2M: "TWO_MONTHS",
  P3M: "THREE_MONTHS",
  P6M: "SIX_MONTHS",
  P1Y: "ONE_YEAR",
};

/** App Store subscription period (`ONE_MONTH`…) as ISO 8601, and back. */
export function appleSubscriptionPeriod(period: string | null): string | null {
  const entry = Object.entries(APPLE_DURATIONS).find(([, value]) => value === period);
  return entry?.[0] ?? null;
}

/** App Store: a Pay As You Go introductory offer of the subscription's own period. */
export function appStoreOfferPlan(
  discount: Pick<ReferralDiscount, "duration" | "months">,
  billingPeriod: string | null,
): StoreOfferPlan<AppleOfferDuration> {
  const months = discountMonths(discount);
  if (months === null) return { ok: false, reason: "discount_forever" };
  const duration = billingPeriod ? APPLE_DURATIONS[billingPeriod] : undefined;
  const periods = discountedPeriods(months, billingPeriod);
  if (!duration || !periods) return { ok: false, reason: "unsupported_period" };
  const length = periodMonths(billingPeriod) ?? 0;
  if (periods > APP_STORE_MAX_PERIODS || periods * length > 12 + 1e-9) {
    return { ok: false, reason: "too_many_periods" };
  }
  return { ok: true, periods, duration };
}

/** 20 → "8 折", 25 → "7.5 折". */
function zhe(percent: number): string {
  const value = Math.round((100 - percent) * 10) / 100;
  return `${Number.isInteger(value) ? value : value.toFixed(1).replace(/0$/, "")} 折`;
}

const percentText = (value: number) =>
  `${Number.isInteger(value) ? value : value.toFixed(1).replace(/\.0$/, "")}%`;

/**
 * "20% off your first payment" / "首期 8 折", "20% off your first 3 months" / "前 3 个月 8 折",
 * "20% off every payment" / "永久 8 折".
 */
export function describeDiscount(discount: ReferralDiscount, locale: "en" | "zh"): string {
  const { percentOff, duration } = discount;
  const months = discount.months ?? 1;
  if (locale === "zh") {
    const off = zhe(percentOff);
    if (duration === "forever") return `永久 ${off}`;
    if (duration === "repeating") return months === 1 ? `首月 ${off}` : `前 ${months} 个月 ${off}`;
    return `首期 ${off}`;
  }
  const off = `${percentText(percentOff)} off`;
  if (duration === "forever") return `${off} every payment`;
  if (duration === "repeating") {
    return months === 1 ? `${off} your first month` : `${off} your first ${months} months`;
  }
  return `${off} your first payment`;
}

const PLAN_NAMES: Record<string, { en: string; zh: string }> = {
  P1W: { en: "weekly", zh: "周付" },
  P1M: { en: "monthly", zh: "月付" },
  P2M: { en: "every-2-months", zh: "双月付" },
  P3M: { en: "quarterly", zh: "季付" },
  P6M: { en: "6-month", zh: "半年付" },
  P1Y: { en: "yearly", zh: "年付" },
};

/** "first 3 months" / "前 3 个月", "first year" / "首年", "first 5 weeks" / "前 5 周". */
function spanText(periods: number, period: string, locale: "en" | "zh"): string {
  const parsed = parseBillingPeriod(period);
  if (!parsed) return "";
  const count = periods * parsed.count;
  if (parsed.unit === "Y") {
    if (locale === "zh") return count === 1 ? "首年" : `前 ${count} 年`;
    return count === 1 ? "first year" : `first ${count} years`;
  }
  if (parsed.unit === "W" || parsed.unit === "D") {
    const weeks = parsed.unit === "W" ? count : Math.ceil(count / 7);
    if (locale === "zh") return weeks === 1 ? "首周" : `前 ${weeks} 周`;
    return weeks === 1 ? "first week" : `first ${weeks} weeks`;
  }
  if (locale === "zh") return count === 1 ? "首月" : `前 ${count} 个月`;
  return count === 1 ? "first month" : `first ${count} months`;
}

/**
 * The discount as it applies to products with these billing periods: "20% off your first year"
 * for yearly plans alone, "20% off: first 3 months monthly, first year yearly" for both.
 * Without known periods it falls back to `describeDiscount`.
 */
export function describeDiscountForPeriods(
  discount: ReferralDiscount,
  locale: "en" | "zh",
  periods: readonly (string | null)[],
): string {
  const months = discountMonths(discount);
  const known = [...new Set(periods.filter((p): p is string => Boolean(periodMonths(p))))].toSorted(
    (a, b) => (periodMonths(a) ?? 0) - (periodMonths(b) ?? 0),
  );
  if (months === null || known.length === 0) return describeDiscount(discount, locale);
  const spans = known.map((period) => ({
    period,
    span: spanText(discountedPeriods(months, period) ?? 1, period, locale),
  }));
  const distinct = [...new Set(spans.map((entry) => entry.span))];
  if (distinct.length === 1) {
    return locale === "zh"
      ? `${distinct[0]} ${zhe(discount.percentOff)}`
      : `${percentText(discount.percentOff)} off your ${distinct[0]}`;
  }
  const parts = spans.map((entry) => {
    const name = PLAN_NAMES[entry.period]?.[locale];
    if (locale === "zh") return name ? `${name}${entry.span}` : entry.span;
    return name ? `${entry.span} ${name}` : entry.span;
  });
  return locale === "zh"
    ? `${zhe(discount.percentOff)}：${parts.join("，")}`
    : `${percentText(discount.percentOff)} off: ${parts.join(", ")}`;
}
