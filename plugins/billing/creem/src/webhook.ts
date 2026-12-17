import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Creem webhook verification and payload normalization.
 *
 * Creem sends `creem-signature: <hex HMAC-SHA256(raw body, webhook secret)>` and nothing else:
 * there is no signed timestamp, so a delivery's age is not authenticated. Replay protection is
 * the event id dedupe in `billing_events` only. Automatic retries keep the event id; a manual
 * resend from the dashboard gets a new id and `created_at`, so it is treated as a new event.
 */

export const CREEM_PROVIDER = "creem" as const;
export const CREEM_SIGNATURE_HEADER = "creem-signature";

/** The events whose payloads this integration consumes. */
export const CREEM_REQUIRED_EVENTS = [
  "checkout.completed",
  "subscription.paid",
  "subscription.trialing",
  "subscription.update",
  "subscription.canceled",
  "subscription.expired",
  "refund.created",
  "dispute.created",
] as const;

export type CreemEventCategory =
  | "checkout_completed"
  | "subscription_paid"
  | "subscription_trialing"
  | "subscription_update"
  | "subscription_ended"
  | "refund"
  | "dispute"
  | "ignored";

const CREEM_EVENT_CATEGORIES: Record<string, CreemEventCategory> = {
  "checkout.completed": "checkout_completed",
  "subscription.paid": "subscription_paid",
  "subscription.trialing": "subscription_trialing",
  "subscription.update": "subscription_update",
  "subscription.canceled": "subscription_ended",
  "subscription.expired": "subscription_ended",
  "refund.created": "refund",
  "dispute.created": "dispute",
};

export function classifyCreemEventType(type: string): CreemEventCategory {
  return CREEM_EVENT_CATEGORIES[type] ?? "ignored";
}

export class CreemWebhookError extends Error {
  readonly code: "invalid_signature";

  constructor(message: string) {
    super(message);
    this.name = "CreemWebhookError";
    this.code = "invalid_signature";
  }
}

/** The hex HMAC-SHA256 Creem signs a raw webhook body with. */
export function computeCreemSignature(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Verifies the `creem-signature` header in constant time. Throws a typed error on a missing,
 * malformed or wrong signature; returns true for a valid one. There is no timestamp header to
 * check — see the replay note at the top of this file.
 */
export function verifyCreemWebhookSignature(input: {
  headers: Headers | Record<string, string | undefined>;
  body: string;
  secret: string;
}): true {
  const secret = input.secret.trim();
  if (!secret) throw new CreemWebhookError("Creem webhook secret is empty");
  const header =
    input.headers instanceof Headers
      ? input.headers.get(CREEM_SIGNATURE_HEADER)
      : Object.entries(input.headers).find(
          ([name]) => name.toLowerCase() === CREEM_SIGNATURE_HEADER,
        )?.[1];
  if (!header || header.trim().length === 0) {
    throw new CreemWebhookError("Missing Creem signature");
  }
  const expected = computeCreemSignature(input.body, secret);
  if (!timingSafeHexEqual(header.trim().toLowerCase(), expected)) {
    throw new CreemWebhookError("Invalid Creem signature");
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Structural payload types (only the fields this integration reads)

export type CreemMetadata = Record<string, unknown> | null | undefined;

export type CreemCustomer = {
  id?: string | null;
  object?: string;
  email?: string | null;
  name?: string | null;
  metadata?: CreemMetadata;
  mode?: string | null;
};

export type CreemDiscount = {
  id?: string | null;
  discountCode?: string | null;
  name?: string | null;
  type?: string | null;
  amount?: number | null;
  duration?: string | null;
  durationInMonths?: number | null;
};

export type CreemProduct = {
  id?: string | null;
  object?: string;
  name?: string | null;
  price?: number | null;
  currency?: string | null;
  billing_type?: string | null;
  billing_period?: string | null;
  recurring_interval?: string | null;
  recurring_interval_count?: number | null;
  trial_period_days?: number | null;
  trial_price?: number | null;
  status?: string | null;
  mode?: string | null;
};

export type CreemOrder = {
  id?: string | null;
  object?: string;
  customer?: string | null;
  product?: string | null;
  amount?: number | null;
  sub_total?: number | null;
  tax_amount?: number | null;
  discount_amount?: number | null;
  amount_due?: number | null;
  amount_paid?: number | null;
  currency?: string | null;
  fx_amount?: number | null;
  fx_currency?: string | null;
  fx_rate?: number | null;
  discount?: string | null;
  status?: string | null;
  type?: string | null;
  transaction?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  mode?: string | null;
};

export type CreemTransaction = {
  id?: string | null;
  object?: string;
  amount?: number | null;
  amount_paid?: number | null;
  discount_amount?: number | null;
  currency?: string | null;
  type?: string | null;
  tax_amount?: number | null;
  status?: string | null;
  refunded_amount?: number | null;
  order?: string | null;
  subscription?: string | null;
  customer?: string | null;
  description?: string | null;
  period_start?: number | null;
  period_end?: number | null;
  created_at?: number | null;
  mode?: string | null;
};

export type CreemSubscriptionItem = {
  id?: string | null;
  object?: string;
  product_id?: string | null;
  price_id?: string | null;
  units?: number | null;
};

export type CreemSubscription = {
  id?: string | null;
  object?: string;
  product?: CreemProduct | string | null;
  customer?: CreemCustomer | string | null;
  items?: CreemSubscriptionItem[] | null;
  collection_method?: string | null;
  status?: string | null;
  last_transaction_id?: string | null;
  last_transaction?: CreemTransaction | null;
  last_transaction_date?: string | null;
  next_transaction_date?: string | null;
  current_period_start_date?: string | null;
  current_period_end_date?: string | null;
  canceled_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  discount?: CreemDiscount | null;
  metadata?: CreemMetadata;
  mode?: string | null;
};

export type CreemCheckout = {
  id?: string | null;
  object?: string;
  request_id?: string | null;
  order?: CreemOrder | null;
  product?: CreemProduct | string | null;
  subscription?: CreemSubscription | string | null;
  customer?: CreemCustomer | string | null;
  units?: number | null;
  custom_fields?: unknown[] | null;
  license_keys?: unknown[] | null;
  status?: string | null;
  metadata?: CreemMetadata;
  discount?: CreemDiscount | null;
  mode?: string | null;
};

export type CreemRefund = {
  id?: string | null;
  object?: string;
  status?: string | null;
  refund_amount?: number | null;
  refund_currency?: string | null;
  reason?: string | null;
  transaction?: CreemTransaction | null;
  subscription?: CreemSubscription | string | null;
  checkout?: CreemCheckout | string | null;
  order?: CreemOrder | null;
  customer?: CreemCustomer | string | null;
  created_at?: number | null;
  mode?: string | null;
};

export type CreemDispute = {
  id?: string | null;
  object?: string;
  amount?: number | null;
  currency?: string | null;
  transaction?: CreemTransaction | null;
  subscription?: CreemSubscription | string | null;
  checkout?: CreemCheckout | string | null;
  order?: CreemOrder | null;
  customer?: CreemCustomer | string | null;
  created_at?: number | null;
  mode?: string | null;
};

export type CreemWebhookEvent<T = unknown> = {
  id: string;
  eventType: string;
  created_at: number;
  object: T;
};

// ---------------------------------------------------------------------------------------------
// Keys and amount helpers

/** Referral customer key for a Creem customer. */
export function creemCustomerKey(customerId: string): string {
  return `creem:${customerId}`;
}

/** Idempotency key for one Creem transaction (one-time order, subscription charge or refund target). */
export function creemPaymentKey(transactionId: string): string {
  return `creem:${transactionId}`;
}

/** A free trial has no transaction id yet; its zero-value event still locks the referral. */
export function creemTrialPaymentKey(subscriptionId: string): string {
  return `creem:trial:${subscriptionId}`;
}

/** Dedupe key for an inbound Creem event (automatic retries keep the id). */
export function creemEventKey(eventId: string): string {
  return `creem:${eventId}`;
}

export function creemEnvironment(
  mode: string | null | undefined,
  fallback: "sandbox" | "live",
): "Sandbox" | "Production" {
  const normalized = mode?.trim().toLowerCase();
  if (normalized === "prod" || normalized === "live" || normalized === "production") {
    return "Production";
  }
  if (normalized === "test" || normalized === "sandbox" || normalized === "local") {
    return "Sandbox";
  }
  return fallback === "live" ? "Production" : "Sandbox";
}

/**
 * Commissionable revenue of a Creem order/transaction: what the customer paid after discount,
 * without tax. `amount_paid` is tax-inclusive (and already discounted), `tax_amount` is the tax
 * inside it in both of Creem's tax modes, so their difference is the pre-tax discounted revenue.
 */
export function creemNetPaidMinor(
  amountPaid: number | null | undefined,
  taxAmount: number | null | undefined,
): number {
  if (typeof amountPaid !== "number" || !Number.isFinite(amountPaid)) return 0;
  if (amountPaid <= 0) return 0;
  const tax = typeof taxAmount === "number" && Number.isFinite(taxAmount) ? taxAmount : 0;
  return Math.max(0, Math.round(amountPaid - tax));
}

/**
 * The pre-tax share of a refund or dispute. Creem refunds and disputes carry the gross paid
 * amount (tax included); the commission is on the net paid amount. A partial refund's tax share
 * scales with its gross amount; a full one gives the whole net amount.
 */
export function creemNetReversalMinor(input: {
  grossAmount: number | null | undefined;
  amountPaid: number | null | undefined;
  taxAmount: number | null | undefined;
}): number {
  const netPaid = creemNetPaidMinor(input.amountPaid, input.taxAmount);
  const grossPaid =
    typeof input.amountPaid === "number" &&
    Number.isFinite(input.amountPaid) &&
    input.amountPaid > 0
      ? input.amountPaid
      : 0;
  const gross =
    typeof input.grossAmount === "number" && Number.isFinite(input.grossAmount)
      ? Math.max(0, input.grossAmount)
      : 0;
  if (gross <= 0 || netPaid <= 0) return 0;
  if (grossPaid <= 0) return netPaid;
  if (gross >= grossPaid) return netPaid;
  return Math.min(netPaid, Math.round((netPaid * gross) / grossPaid));
}
