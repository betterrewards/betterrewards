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
import {
  convertToSettlementCurrency,
  normalizeCurrency,
  type PaymentSettlement,
} from "./shared/currency";

/** A successful payment, normalized from a Stripe invoice, Checkout Session, or PaymentIntent. */
export type NormalizedPayment = {
  /** Stable id of the money movement (PaymentIntent or charge). One earning per key. */
  paymentKey: string;
  currency: string;
  occurredAt: Date;
  lineItems: readonly RevenueLineItem[];
};

/**
 * Re-expresses a payment and its line items in Stripe's settlement currency so multi-currency
 * checkouts (JPY, EUR, GBP, etc.) settle cleanly into the merchant's home currency.
 */
export function settlePayment(
  payment: NormalizedPayment,
  settlement: PaymentSettlement | null,
): NormalizedPayment {
  if (!settlement) return payment;
  const targetCurrency = normalizeCurrency(settlement.settledCurrency);
  if (normalizeCurrency(payment.currency) === targetCurrency) return payment;
  return {
    ...payment,
    currency: targetCurrency,
    lineItems: payment.lineItems.map((line) => ({
      ...line,
      amount: convertToSettlementCurrency(line.amount, settlement),
      taxAmount: convertToSettlementCurrency(line.taxAmount, settlement),
    })),
  };
}

export type EarningSkipReason =
  | "partner_cannot_earn"
  | "first_payment_only"
  | "fixed_duration_elapsed"
  | "no_commissionable_revenue"
  | "currency_mismatch"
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
    input.program.eligibleStripeProductIds,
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
      currency: input.payment.currency,
      paymentKey: input.payment.paymentKey,
      holdDays: rule.holdDays,
      now: input.now,
    }),
  };
}

export type StripeEventCategory =
  | "checkout_completed"
  | "invoice_paid"
  | "payment_intent_succeeded"
  | "charge_refunded"
  | "dispute_created"
  | "dispute_closed"
  | "subscription_updated"
  | "subscription_deleted"
  | "ignored";

const STRIPE_EVENT_CATEGORIES: Record<string, StripeEventCategory> = {
  "checkout.session.completed": "checkout_completed",
  "checkout.session.async_payment_succeeded": "checkout_completed",
  "invoice.paid": "invoice_paid",
  "payment_intent.succeeded": "payment_intent_succeeded",
  "charge.refunded": "charge_refunded",
  "charge.dispute.created": "dispute_created",
  "charge.dispute.closed": "dispute_closed",
  "customer.subscription.updated": "subscription_updated",
  "customer.subscription.deleted": "subscription_deleted",
};

/** The Stripe events the webhook endpoint must subscribe to. */
export const HANDLED_STRIPE_EVENTS = Object.keys(STRIPE_EVENT_CATEGORIES);

export function classifyStripeEventType(type: string): StripeEventCategory {
  return STRIPE_EVENT_CATEGORIES[type] ?? "ignored";
}
