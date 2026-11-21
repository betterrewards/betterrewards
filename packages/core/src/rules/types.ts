/** Percentage in basis points (2000 = 20%), or a flat amount in minor units of one currency. */
export type CommissionRate =
  | { type: "percent"; bps: number }
  | { type: "flat"; amount: number; currency: string };

/**
 * Which payments of an attributed customer earn a commission.
 * - first_payment: only the first payment
 * - fixed_months: every payment within N months of the first earning
 * - lifetime: every payment
 */
export type CommissionDuration =
  | { kind: "first_payment" }
  | { kind: "fixed_months"; months: number }
  | { kind: "lifetime" };

export type CommissionRule = {
  rate: CommissionRate;
  duration: CommissionDuration;
  /** Days an earning stays pending (refundable) before it is approved. */
  holdDays: number;
};

export type ProgramTerms = CommissionRule & {
  /** Days a click can still be attributed to a payment. */
  attributionWindowDays: number;
  /** Stripe Product ids this program pays on. Empty = every product. */
  eligibleStripeProductIds: readonly string[];
};

/** Per-partner override; any field left out inherits the program's value. */
export type PartnerOverride = Partial<CommissionRule>;

export type RevenueLineItem = {
  /** Post-discount line total in minor units (tax-inclusive when Stripe reports it so). */
  amount: number;
  taxAmount: number;
  stripeProductId?: string | null;
};

export type ValidationIssue = { path: string; message: string };
