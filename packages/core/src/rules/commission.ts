import { isCurrencyCode, normalizeCurrency } from "../shared/currency";
import type {
  CommissionRate,
  CommissionRule,
  PartnerOverride,
  ProgramTerms,
  RevenueLineItem,
  ValidationIssue,
} from "./types";

export const MAX_BPS = 10_000;
export const MAX_HOLD_DAYS = 365;
export const MAX_DURATION_MONTHS = 120;

export type CommissionSkipReason = "no_commissionable_revenue";

/** A commission in minor units of `currency`: the payment's for a percent rate, its own for a flat one. */
export type CommissionAmount = {
  amount: number;
  currency: string;
  skipReason?: CommissionSkipReason;
};

/**
 * Revenue a commission is computed from: eligible line items, net of tax, never negative.
 * Lines without a product id (e.g. a fallback total) are always eligible.
 */
export function calculateCommissionableRevenue(
  lineItems: readonly RevenueLineItem[],
  eligibleProductIds: readonly string[],
): number {
  const filter = eligibleProductIds.length > 0 ? new Set(eligibleProductIds) : null;
  let total = 0;
  for (const line of lineItems) {
    if (filter && line.productId != null && !filter.has(line.productId)) continue;
    // Credit lines (a proration's unused time, a credit note) count against the charge, so an
    // upgrade earns on what it charges rather than on the new plan's full line.
    total += line.amount - line.taxAmount;
  }
  return Math.max(0, total);
}

/**
 * Percent rates are floored to whole minor units of the payment's currency. A flat rate is paid
 * as set, in its own currency, whatever the payment's (nothing is ever converted).
 */
export function calculateCommission(
  rate: CommissionRate,
  commissionableRevenue: number,
  paymentCurrency: string,
): CommissionAmount {
  const currency = normalizeCurrency(rate.type === "flat" ? rate.currency : paymentCurrency);
  if (commissionableRevenue <= 0) {
    return { amount: 0, currency, skipReason: "no_commissionable_revenue" };
  }
  if (rate.type === "percent") {
    return { amount: Math.floor((commissionableRevenue * rate.bps) / MAX_BPS), currency };
  }
  return { amount: rate.amount, currency };
}

/**
 * Layers a group's override under a partner's: field by field, the partner wins, and a rate
 * (percent or flat) is replaced whole. 0% and 0 hold days are values, not "unset" (`??`, not
 * truthiness). Null when neither layer sets anything.
 */
export function layerOverrides(
  group: PartnerOverride | null | undefined,
  partner: PartnerOverride | null | undefined,
): PartnerOverride | null {
  const layered: PartnerOverride = {};
  const rate = partner?.rate ?? group?.rate;
  const duration = partner?.duration ?? group?.duration;
  const holdDays = partner?.holdDays ?? group?.holdDays;
  if (rate) layered.rate = rate;
  if (duration) layered.duration = duration;
  if (holdDays !== undefined) layered.holdDays = holdDays;
  return Object.keys(layered).length > 0 ? layered : null;
}

export function resolveCommissionRule(
  program: ProgramTerms,
  override?: PartnerOverride | null,
): CommissionRule {
  return {
    rate: override?.rate ?? program.rate,
    duration: override?.duration ?? program.duration,
    holdDays: override?.holdDays ?? program.holdDays,
  };
}

const isNonNegativeInt = (value: number) => Number.isInteger(value) && value >= 0;

export function validateCommissionRate(rate: CommissionRate): ValidationIssue[] {
  if (rate.type === "percent") {
    return isNonNegativeInt(rate.bps) && rate.bps <= MAX_BPS
      ? []
      : [{ path: "rate.bps", message: `must be an integer between 0 and ${MAX_BPS}` }];
  }
  const issues: ValidationIssue[] = [];
  if (!Number.isInteger(rate.amount) || rate.amount <= 0) {
    issues.push({ path: "rate.amount", message: "must be a positive integer in minor units" });
  }
  if (!isCurrencyCode(normalizeCurrency(rate.currency))) {
    issues.push({ path: "rate.currency", message: "must be a three-letter ISO currency code" });
  }
  return issues;
}

export function validateCommissionRule(rule: CommissionRule): ValidationIssue[] {
  const issues = validateCommissionRate(rule.rate);
  if (
    rule.duration.kind === "fixed_months" &&
    (!Number.isInteger(rule.duration.months) ||
      rule.duration.months < 1 ||
      rule.duration.months > MAX_DURATION_MONTHS)
  ) {
    issues.push({
      path: "duration.months",
      message: `must be an integer between 1 and ${MAX_DURATION_MONTHS}`,
    });
  }
  if (!isNonNegativeInt(rule.holdDays) || rule.holdDays > MAX_HOLD_DAYS) {
    issues.push({ path: "holdDays", message: `must be an integer between 0 and ${MAX_HOLD_DAYS}` });
  }
  return issues;
}
