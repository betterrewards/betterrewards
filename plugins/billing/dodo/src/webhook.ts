import { verifyStandardWebhook } from "@betterrewards/standard-webhooks";

/** Dodo Payments signs webhooks with Standard Webhooks (webhook-id/timestamp/signature). */
export const DODO_PROVIDER = "dodo" as const;

/**
 * Events our integration needs from a Dodo Payments endpoint. `subscription.*` events also carry
 * the subscription object (product, metadata, start) that a later payment webhook may omit.
 * Docs: https://docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide
 */
export const DODO_REQUIRED_EVENTS = [
  "payment.succeeded",
  "payment.failed",
  "refund.succeeded",
  "refund.failed",
  "dispute.opened",
  "dispute.won",
  "dispute.lost",
  "subscription.active",
  "subscription.renewed",
  "subscription.on_hold",
  "subscription.plan_changed",
  "subscription.cancelled",
  "subscription.expired",
  "subscription.failed",
] as const;

export type DodoRequiredEvent = (typeof DODO_REQUIRED_EVENTS)[number];

export type DodoMetadataValue = string | number | boolean;
export type DodoMetadata = Record<string, DodoMetadataValue>;

export type DodoCustomer = {
  customer_id: string;
  email?: string | null;
  name?: string | null;
  metadata?: DodoMetadata | null;
};

export type DodoProductCartItem = {
  product_id: string;
  quantity?: number | null;
  addons?: readonly { addon_id: string; quantity?: number | null }[] | null;
  amount?: number | null;
};

export type DodoDiscount = {
  discount_id: string;
  code?: string | null;
  type?: string | null;
  amount?: number | null;
  position?: number | null;
  times_used?: number | null;
  restricted_to?: readonly string[] | null;
  subscription_cycles?: number | null;
  expires_at?: string | null;
  starts_at?: string | null;
  usage_limit?: number | null;
  name?: string | null;
  metadata?: DodoMetadata | null;
};

export type DodoPayment = {
  payment_id: string;
  total_amount: number;
  tax?: number | null;
  currency: string;
  customer?: DodoCustomer | null;
  product_cart?: readonly DodoProductCartItem[] | null;
  /** Not sent on subscription payments (FAQ Q132); accepted when present. */
  product_id?: string | null;
  discount_id?: string | null;
  discounts?: readonly DodoDiscount[] | null;
  subscription_id?: string | null;
  subscription_ids?: readonly string[] | null;
  metadata?: DodoMetadata | null;
  created_at?: string | null;
  status?: string | null;
  charge_type?: "new" | "renewal" | "plan_change" | "on_demand" | null;
  service_periods?:
    | readonly {
        subscription_id: string;
        starts_at?: string | null;
        ends_at?: string | null;
      }[]
    | null;
  is_multi_subscription?: boolean | null;
  is_update_payment_method?: boolean | null;
};

export type DodoRefund = {
  refund_id: string;
  payment_id: string;
  amount?: number | null;
  currency?: string | null;
  status?: string | null;
  is_partial?: boolean | null;
  created_at?: string | null;
  metadata?: DodoMetadata | null;
  customer?: DodoCustomer | null;
  reason?: string | null;
};

export type DodoDispute = {
  dispute_id: string;
  payment_id: string;
  /** A string in the API (decimal precision); never used for the reversal share. */
  amount?: string | number | null;
  currency?: string | null;
  dispute_status?: string | null;
  dispute_stage?: string | null;
  created_at?: string | null;
  customer?: DodoCustomer | null;
};

export type DodoSubscription = {
  subscription_id: string;
  product_id?: string | null;
  status?: string | null;
  metadata?: DodoMetadata | null;
  customer?: DodoCustomer | null;
  created_at?: string | null;
  cancelled_at?: string | null;
  expires_at?: string | null;
  next_billing_date?: string | null;
  previous_billing_date?: string | null;
  payment_id?: string | null;
};

export type DodoWebhookEnvelope<T = unknown> = {
  business_id?: string;
  type: string;
  timestamp: string;
  data: T;
};

export type DodoEventCategory =
  | "payment_succeeded"
  | "refund_succeeded"
  | "refund_failed"
  | "dispute_opened"
  | "dispute_won"
  | "subscription_plan_changed"
  | "subscription_ended"
  | "subscription_context"
  | "ignored";

/**
 * Classifies a Dodo webhook `type` into how processing treats it. Signature authentication is
 * separate (see `verifyDodoWebhook`); everything not listed is recorded as ignored.
 */
export function classifyDodoEvent(type: string): DodoEventCategory {
  switch (type) {
    case "payment.succeeded":
      return "payment_succeeded";
    case "refund.succeeded":
      return "refund_succeeded";
    case "refund.failed":
      return "refund_failed";
    case "dispute.opened":
      return "dispute_opened";
    case "dispute.won":
      return "dispute_won";
    case "subscription.plan_changed":
      return "subscription_plan_changed";
    case "subscription.cancelled":
    case "subscription.expired":
      return "subscription_ended";
    case "subscription.active":
    case "subscription.renewed":
    case "subscription.updated":
    case "subscription.on_hold":
    case "subscription.past_due":
    case "subscription.paused":
    case "subscription.unpaused":
    case "subscription.failed":
    case "subscription.update_payment_method":
    case "subscription.payment_method_inactive":
      return "subscription_context";
    default:
      return "ignored";
  }
}

/** Stable referral customer key: `dodo:<customer_id>`. */
export function dodoCustomerKey(customerId: string): string {
  return `${DODO_PROVIDER}:${customerId}`;
}

/** Stable payment key: `dodo:<payment_id>`. */
export function dodoPaymentKey(paymentId: string): string {
  return `${DODO_PROVIDER}:${paymentId}`;
}

/** The provider-side id from a key made by {@link dodoCustomerKey}/{@link dodoPaymentKey}. */
export function dodoIdFromKey(key: string): string | null {
  const prefix = `${DODO_PROVIDER}:`;
  return key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : null;
}

export type VerifyDodoWebhookInput = {
  headers: Headers | Record<string, string | undefined>;
  body: string;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
};

/**
 * Verifies a Dodo Payments delivery (Standard Webhooks headers) and returns its `webhook-id`,
 * the idempotency key. Throws `StandardWebhookVerificationError` on a bad or stale signature.
 * Docs: https://docs.dodopayments.com/developer-resources/webhooks#verifying-signatures
 */
export function verifyDodoWebhook(input: VerifyDodoWebhookInput): Promise<string> {
  return verifyStandardWebhook({
    headers: input.headers,
    body: input.body,
    secret: input.secret,
    now: input.now,
    toleranceSeconds: input.toleranceSeconds,
  });
}
