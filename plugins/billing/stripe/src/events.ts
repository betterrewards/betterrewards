export type StripeEventCategory =
  | "checkout_completed"
  | "invoice_paid"
  | "payment_intent_succeeded"
  | "charge_refunded"
  | "refund_updated"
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
  "charge.refund.updated": "refund_updated",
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
