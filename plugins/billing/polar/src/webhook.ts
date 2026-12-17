import {
  StandardWebhookVerificationError,
  verifyStandardWebhook,
  type StandardWebhookHeaders,
} from "@betterrewards/standard-webhooks";

/**
 * Polar signs webhooks with Standard Webhooks (https://polar.sh/docs/integrate/webhooks/delivery):
 * headers `webhook-id`, `webhook-timestamp` and `webhook-signature`. The `webhook-id` header is
 * the event id, reused on every retry and redelivery, so it deduplicates events.
 *
 * Endpoints created before 2026-09-08 used Polar's original HMAC: the key is the UTF-8 bytes of
 * the full `whsec_…` secret string instead of the base64-decoded Standard Webhooks key. Newer
 * endpoints report `uses_standard_webhook_signature`, but the secret alone does not say which
 * scheme applies, and Polar's SDKs try both. We do too: Standard Webhooks first, then the
 * legacy UTF-8 key when only the key format differs.
 */
export async function verifyPolarWebhook(input: {
  headers: StandardWebhookHeaders;
  body: string | Uint8Array;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
}): Promise<string> {
  try {
    return await verifyStandardWebhook({ ...input, secretEncoding: "base64" });
  } catch (error) {
    if (
      error instanceof StandardWebhookVerificationError &&
      (error.code === "invalid_signature" || error.code === "invalid_secret")
    ) {
      return await verifyStandardWebhook({ ...input, secretEncoding: "utf8" });
    }
    throw error;
  }
}

export type PolarMetadata = Record<string, string | number | boolean>;

export type PolarWebhookEnvelope<T = unknown> = {
  type: string;
  timestamp: string;
  api_version?: string;
  data: T;
};

export type PolarOrderItem = {
  id?: string;
  label?: string;
  /** In cents, before discounts and taxes. Negative for a proration credit. */
  amount: number;
  tax_amount?: number | null;
  proration?: boolean;
  product_price_id?: string | null;
};

export type PolarOrderCustomer = {
  id: string;
  external_id?: string | null;
  email?: string | null;
  name?: string | null;
  metadata?: PolarMetadata | null;
};

export type PolarOrderProduct = {
  id: string;
  name?: string;
  is_archived?: boolean;
};

export type PolarOrderSubscription = {
  id: string;
  product_id?: string;
  status?: string;
  started_at?: string | null;
  created_at?: string | null;
  current_period_start?: string | null;
  current_period_end?: string | null;
  trial_start?: string | null;
  trial_end?: string | null;
  ends_at?: string | null;
  ended_at?: string | null;
  customer_id?: string;
  metadata?: PolarMetadata | null;
};

export type PolarOrderDiscount = {
  id: string;
  name?: string;
  code?: string | null;
  type?: string;
  basis_points?: number;
  duration?: string;
  duration_in_months?: number | null;
  products?: ReadonlyArray<{ id: string } | string>;
};

export type PolarOrder = {
  id: string;
  created_at?: string;
  status?: string;
  paid?: boolean;
  subtotal_amount: number;
  discount_amount?: number | null;
  net_amount: number;
  tax_amount?: number | null;
  total_amount?: number | null;
  applied_balance_amount?: number | null;
  due_amount?: number | null;
  refunded_amount?: number | null;
  refunded_tax_amount?: number | null;
  currency: string;
  billing_reason?: string | null;
  customer_id: string;
  product_id?: string | null;
  discount_id?: string | null;
  subscription_id?: string | null;
  checkout_id?: string | null;
  metadata?: PolarMetadata | null;
  customer?: PolarOrderCustomer | null;
  product?: PolarOrderProduct | null;
  discount?: PolarOrderDiscount | null;
  subscription?: PolarOrderSubscription | null;
  items?: readonly PolarOrderItem[] | null;
  description?: string;
  refundable_amount?: number;
  refundable_tax_amount?: number;
};

export type PolarRefund = {
  id: string;
  created_at?: string;
  status: string;
  reason?: string | null;
  /** Net amount in cents, without tax. */
  amount: number;
  tax_amount?: number | null;
  currency: string;
  order_id: string;
  subscription_id?: string | null;
  customer_id?: string;
};

export type PolarDispute = {
  id: string;
  created_at?: string;
  status: string;
  resolved?: boolean;
  closed?: boolean;
  /** Net disputed amount in cents, without tax. */
  amount: number;
  tax_amount?: number | null;
  currency: string;
  order_id: string;
  payment_id?: string;
  reason?: string | null;
  customer?: PolarOrderCustomer | null;
};

export type PolarSubscription = {
  id: string;
  created_at?: string;
  status?: string;
  started_at?: string | null;
  current_period_start?: string | null;
  current_period_end?: string | null;
  trial_start?: string | null;
  trial_end?: string | null;
  cancel_at_period_end?: boolean;
  canceled_at?: string | null;
  ends_at?: string | null;
  ended_at?: string | null;
  customer_id: string;
  product_id: string;
  discount_id?: string | null;
  metadata?: PolarMetadata | null;
  customer?: PolarOrderCustomer | null;
};

export type PolarWebhookEventKind =
  | "order_paid"
  | "refund"
  | "dispute"
  | "subscription_updated"
  | "subscription_revoked"
  | "ignored";

/** All Polar events this integration subscribes to and handles. */
export const POLAR_WEBHOOK_EVENTS = [
  "order.paid",
  "refund.created",
  "refund.updated",
  "dispute.created",
  "dispute.updated",
  "subscription.updated",
  "subscription.revoked",
] as const;

/** Classifies a Polar webhook event type; anything else is acknowledged and ignored. */
export function classifyPolarEvent(type: string): PolarWebhookEventKind {
  switch (type) {
    case "order.paid":
      return "order_paid";
    case "refund.created":
    case "refund.updated":
      return "refund";
    case "dispute.created":
    case "dispute.updated":
      return "dispute";
    case "subscription.updated":
      return "subscription_updated";
    case "subscription.revoked":
      return "subscription_revoked";
    default:
      return "ignored";
  }
}

/** Stable customer key for a Polar customer id. */
export function polarCustomerKey(customerId: string): string {
  return `polar:${customerId}`;
}

/** Stable payment key for a Polar order id. */
export function polarPaymentKey(orderId: string): string {
  return `polar:${orderId}`;
}
