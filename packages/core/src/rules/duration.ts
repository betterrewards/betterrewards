import { addUtcMonths } from "../shared/time";
import type { CommissionDuration } from "./types";

export type DurationDecision =
  | { commissionable: true }
  | { commissionable: false; reason: "first_payment_only" | "fixed_duration_elapsed" };

/**
 * The moment a customer's earning history starts for duration purposes: the earlier of the
 * first commission recorded here and `earnedSince` (when an imported customer first paid on
 * the old platform). Undefined when neither is known — the customer is new, as far as anyone
 * here can tell.
 */
export function firstEarnedAnchor(
  firstEarningAt: Date | null | undefined,
  earnedSince: Date | null | undefined,
): Date | undefined {
  if (!firstEarningAt) return earnedSince ?? undefined;
  if (!earnedSince) return firstEarningAt;
  return earnedSince.getTime() < firstEarningAt.getTime() ? earnedSince : firstEarningAt;
}

/**
 * `firstEarnedAt` is the referral's first earning (undefined = this is the first payment).
 * fixed_months is anchored on that first earning, not on signup, so a trial's window starts when
 * the customer first pays.
 */
export function evaluateCommissionDuration(input: {
  duration: CommissionDuration;
  firstEarnedAt: Date | undefined;
  asOf: Date;
}): DurationDecision {
  if (input.firstEarnedAt === undefined) return { commissionable: true };
  if (input.duration.kind === "first_payment") {
    return { commissionable: false, reason: "first_payment_only" };
  }
  if (input.duration.kind === "lifetime") return { commissionable: true };
  const windowEnd = addUtcMonths(input.firstEarnedAt, input.duration.months);
  return input.asOf.getTime() < windowEnd.getTime()
    ? { commissionable: true }
    : { commissionable: false, reason: "fixed_duration_elapsed" };
}
