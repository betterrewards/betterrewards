import { canEarnFromExistingReferral, type PartnerStatus } from "./attribution/index";
import { createEarning } from "./ledger/entries";
import type { LedgerEntry } from "./ledger/types";
import {
  calculateCommission,
  calculateCommissionableRevenue,
  resolveCommissionRule,
} from "./rules/commission";
import { evaluateCommissionDuration } from "./rules/duration";
import type { PartnerOverride, ProgramTerms, RevenueLineItem } from "./rules/types";

/** A successful payment, normalized from any billing provider. */
export type NormalizedPayment = {
  /** Stable id of the money movement. One earning per key. */
  paymentKey: string;
  currency: string;
  occurredAt: Date;
  lineItems: readonly RevenueLineItem[];
};

export type EarningSkipReason =
  | "partner_cannot_earn"
  | "first_payment_only"
  | "fixed_duration_elapsed"
  | "no_commissionable_revenue"
  | "zero_commission";

export type EarningPlan =
  | { action: "earn"; entry: LedgerEntry; commissionableRevenue: number }
  | { action: "skip"; reason: EarningSkipReason };

/** Decides whether an attributed payment earns a commission, and builds the pending entry. */
export function planEarning(input: {
  payment: NormalizedPayment;
  partnerId: string;
  partnerStatus: PartnerStatus;
  referralId: string;
  /** The referral's first earning, or undefined if this would be the first. */
  firstEarnedAt: Date | undefined;
  program: ProgramTerms;
  override: PartnerOverride | null;
  now: Date;
}): EarningPlan {
  if (!canEarnFromExistingReferral(input.partnerStatus)) {
    return { action: "skip", reason: "partner_cannot_earn" };
  }

  const rule = resolveCommissionRule(input.program, input.override);
  const duration = evaluateCommissionDuration({
    duration: rule.duration,
    firstEarnedAt: input.firstEarnedAt,
    asOf: input.payment.occurredAt,
  });
  if (!duration.commissionable) return { action: "skip", reason: duration.reason };

  const revenue = calculateCommissionableRevenue(
    input.payment.lineItems,
    input.program.eligibleProductIds,
  );
  const commission = calculateCommission(rule.rate, revenue, input.payment.currency);
  if (commission.skipReason) return { action: "skip", reason: commission.skipReason };
  if (commission.amount <= 0) return { action: "skip", reason: "zero_commission" };

  return {
    action: "earn",
    commissionableRevenue: revenue,
    entry: createEarning({
      partnerId: input.partnerId,
      referralId: input.referralId,
      amount: commission.amount,
      currency: commission.currency,
      paymentKey: input.payment.paymentKey,
      holdDays: rule.holdDays,
      now: input.now,
    }),
  };
}
