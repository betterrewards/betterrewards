import { CLICK_METADATA_KEY, parseClickId, type RevenueLineItem } from "@betterrewards/core";

// Pure mapping from Stripe objects to core inputs. Structural types keep this testable with
// plain fixtures and independent of the SDK's large type surface.

type IdOrObject = string | { id: string } | null | undefined;
const idOf = (value: IdOrObject): string | null =>
  value == null ? null : typeof value === "string" ? value : value.id;

/** Checkout Session line item: amount_total is post-discount and includes tax. */
export function checkoutLineItemToRevenue(item: {
  amount_total: number;
  amount_tax: number;
  price?: { product: IdOrObject } | null;
}): RevenueLineItem {
  return {
    amount: item.amount_total,
    taxAmount: item.amount_tax,
    stripeProductId: idOf(item.price?.product),
  };
}

/**
 * Invoice line: `amount` excludes discounts; exclusive taxes are not part of it, inclusive
 * taxes are. Commissionable = amount - discounts - inclusive tax.
 */
export function invoiceLineToRevenue(line: {
  amount: number;
  discount_amounts?: ReadonlyArray<{ amount: number }> | null;
  taxes?: ReadonlyArray<{ amount: number; tax_behavior: string }> | null;
  pricing?: { price_details?: { product: string } } | null;
  price?: { product: IdOrObject } | null;
}): RevenueLineItem {
  const discounts = (line.discount_amounts ?? []).reduce((sum, d) => sum + d.amount, 0);
  const inclusiveTax = (line.taxes ?? [])
    .filter((tax) => tax.tax_behavior === "inclusive")
    .reduce((sum, tax) => sum + tax.amount, 0);
  return {
    amount: line.amount - discounts,
    taxAmount: inclusiveTax,
    stripeProductId: line.pricing?.price_details?.product ?? idOf(line.price?.product) ?? null,
  };
}

/** The click id the SDK put on a Checkout Session or customer, if it is one of ours. */
export function clickIdFromSignals(input: {
  clientReferenceId?: string | null;
  metadata?: Record<string, string> | null;
}): string | null {
  return (
    parseClickId(input.clientReferenceId) ?? parseClickId(input.metadata?.[CLICK_METADATA_KEY])
  );
}

export function stripeIdOf(value: IdOrObject): string | null {
  return idOf(value);
}

/** Minimal shapes of the Stripe objects the processor reads from webhook payloads. */
export type CheckoutSessionPayload = {
  id: string;
  mode: "payment" | "setup" | "subscription";
  status: string | null;
  payment_status: "paid" | "unpaid" | "no_payment_required";
  customer: IdOrObject;
  client_reference_id: string | null;
  metadata: Record<string, string> | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null } | null;
  currency: string | null;
  payment_intent: IdOrObject;
  subscription: IdOrObject;
  discounts?: ReadonlyArray<{ promotion_code?: IdOrObject }> | null;
  created: number;
};

export type InvoicePayload = {
  id: string;
  customer: IdOrObject;
  customer_email?: string | null;
  currency: string;
  amount_paid: number;
  billing_reason: string | null;
  created: number;
  status_transitions?: { paid_at: number | null } | null;
  parent?: { subscription_details?: { subscription: IdOrObject } | null } | null;
  lines: {
    has_more: boolean;
    data: Parameters<typeof invoiceLineToRevenue>[0][];
  };
};

export type ChargePayload = {
  id: string;
  amount: number;
  amount_refunded: number;
  payment_intent: IdOrObject;
  customer: IdOrObject;
};

export type RefundPayload = {
  id: string;
  amount: number;
  /** pending, requires_action, succeeded, failed or canceled. */
  status?: string | null;
  charge: IdOrObject;
  payment_intent: IdOrObject;
};

export type DisputePayload = {
  id: string;
  amount: number;
  /** needs_response, under_review, won, lost; warning_* for inquiries. */
  status?: string;
  charge: IdOrObject;
  payment_intent: IdOrObject;
};

export type SubscriptionPayload = {
  id: string;
  customer: IdOrObject;
  status: string;
  ended_at?: number | null;
};

export type PaymentIntentPayload = {
  id: string;
  amount: number;
  amount_received?: number;
  currency: string;
  customer: IdOrObject;
  metadata: Record<string, string> | null;
  receipt_email?: string | null;
  /** Present on older Stripe API versions when the PaymentIntent belongs to an invoice. */
  invoice?: IdOrObject;
  created: number;
};
