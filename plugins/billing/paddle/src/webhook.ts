/**
 * Paddle Billing webhook verification, payload shapes and event classification.
 *
 * Pure and platform-neutral (WebCrypto only): the same code runs in Node and Workers.
 *
 * Docs:
 * - Signatures: https://developer.paddle.com/webhooks/about/signature-verification
 * - Event model: https://developer.paddle.com/webhooks/about/how-webhooks-work
 * - transaction.completed: https://developer.paddle.com/webhooks/transactions/transaction-completed
 * - adjustment.created/updated: https://developer.paddle.com/webhooks/adjustments/adjustment-created
 * - subscription.updated/canceled: https://developer.paddle.com/webhooks/subscriptions/subscription-updated
 * - Money as minor-unit strings: https://developer.paddle.com/api-reference/about/data-types
 */

export const PADDLE_SIGNATURE_HEADER = "Paddle-Signature";
/** Signatures older or newer than this are refused (replay protection). */
export const PADDLE_SIGNATURE_TOLERANCE_SECONDS = 300;

/** Events the integration subscribes to when it creates the notification destination. */
export const PADDLE_REQUIRED_EVENTS = [
  "transaction.completed",
  "adjustment.created",
  "adjustment.updated",
  "subscription.updated",
  "subscription.canceled",
] as const;

export type PaddleEventType = string;

export type PaddleEvent<T = Record<string, unknown>> = {
  event_id: string;
  event_type: PaddleEventType;
  occurred_at: string;
  notification_id?: string;
  data: T;
};

export type PaddleMoney = { amount: string; currency_code?: string };

export type PaddleTotals = {
  subtotal?: string;
  discount?: string;
  tax?: string;
  total?: string;
  grand_total?: string;
  fee?: string | null;
  earnings?: string | null;
  currency_code?: string;
  credit?: string;
  balance?: string;
};

export type PaddleLineItem = {
  id?: string;
  price_id?: string;
  quantity?: number;
  tax_rate?: string;
  product?: { id?: string; name?: string } | null;
  totals?: PaddleTotals;
  unit_totals?: PaddleTotals;
};

export type PaddleTransaction = {
  id: string;
  status?: string;
  customer_id?: string | null;
  subscription_id?: string | null;
  currency_code?: string;
  origin?: string;
  discount_id?: string | null;
  custom_data?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
  billed_at?: string | null;
  billing_period?: { starts_at?: string; ends_at?: string } | null;
  details?: { totals?: PaddleTotals; line_items?: PaddleLineItem[] } | null;
};

export type PaddleAdjustmentItem = {
  id?: string;
  item_id?: string;
  type?: string;
  amount?: string | null;
  totals?: PaddleTotals;
};

export type PaddleAdjustment = {
  id: string;
  action: string;
  type?: string | null;
  transaction_id: string;
  subscription_id?: string | null;
  customer_id?: string;
  reason?: string | null;
  status: string;
  currency_code?: string;
  items?: PaddleAdjustmentItem[] | null;
  totals?: PaddleTotals;
  created_at?: string;
  updated_at?: string;
};

export type PaddleSubscriptionItem = {
  status?: string;
  quantity?: number;
  recurring?: boolean;
  price?: PaddlePrice;
  product?: { id?: string; name?: string } | null;
};

export type PaddleSubscription = {
  id: string;
  status: string;
  customer_id: string;
  currency_code?: string;
  created_at?: string;
  updated_at?: string;
  started_at?: string | null;
  first_billed_at?: string | null;
  canceled_at?: string | null;
  paused_at?: string | null;
  next_billed_at?: string | null;
  items?: PaddleSubscriptionItem[];
  custom_data?: Record<string, unknown> | null;
  scheduled_change?: { action: string; effective_at: string; resume_at?: string | null } | null;
  current_billing_period?: { starts_at?: string; ends_at?: string } | null;
};

export type PaddlePrice = {
  id: string;
  product_id?: string;
  name?: string | null;
  status?: string;
  billing_cycle?: { interval: string; frequency: number } | null;
  unit_price?: PaddleMoney;
  custom_data?: Record<string, unknown> | null;
};

export type PaddleProduct = {
  id: string;
  name: string;
  status?: string;
  prices?: PaddlePrice[];
};

export class PaddleSignatureError extends Error {
  constructor(
    readonly code: "missing_header" | "malformed_header" | "stale_timestamp" | "invalid_signature",
  ) {
    super(`Paddle-Signature verification failed: ${code}`);
    this.name = "PaddleSignatureError";
  }
}

export type PaddleSignatureInput = {
  headers: { get(name: string): string | null };
  body: string;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
};

const HEX_SIGNATURE = /^[0-9a-f]{64}$/i;

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

type ParsedSignature = { timestamp: string; signatures: string[] };

function parseSignatureHeader(header: string): ParsedSignature {
  const fields = new Map<string, string[]>();
  for (const rawPart of header.split(";")) {
    const part = rawPart.trim();
    if (!part) throw new PaddleSignatureError("malformed_header");
    const separator = part.indexOf("=");
    if (separator <= 0) throw new PaddleSignatureError("malformed_header");
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!value) throw new PaddleSignatureError("malformed_header");
    if (key !== "ts" && key !== "h1") throw new PaddleSignatureError("malformed_header");
    const list = fields.get(key) ?? [];
    list.push(value);
    fields.set(key, list);
  }
  const timestamps = fields.get("ts") ?? [];
  const signatures = fields.get("h1") ?? [];
  if (timestamps.length !== 1 || signatures.length === 0) {
    throw new PaddleSignatureError("malformed_header");
  }
  const timestamp = timestamps.at(0);
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) {
    throw new PaddleSignatureError("malformed_header");
  }
  if (signatures.some((value) => !HEX_SIGNATURE.test(value))) {
    throw new PaddleSignatureError("malformed_header");
  }
  return { timestamp, signatures };
}

/**
 * Verifies Paddle's `Paddle-Signature` header: `ts=<unix>;h1=<hex>` (possibly several `h1`
 * values during secret rotation), HMAC-SHA256 hex over `${ts}:${rawBody}` keyed with the
 * destination's secret key string. Returns the signed timestamp.
 */
export async function verifyPaddleSignature(
  input: PaddleSignatureInput,
): Promise<{ timestamp: number }> {
  const header = input.headers.get(PADDLE_SIGNATURE_HEADER);
  if (!header) throw new PaddleSignatureError("missing_header");
  const { timestamp, signatures } = parseSignatureHeader(header);
  const timestampSeconds = Number.parseInt(timestamp, 10);
  if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds <= 0) {
    throw new PaddleSignatureError("malformed_header");
  }
  const tolerance = input.toleranceSeconds ?? PADDLE_SIGNATURE_TOLERANCE_SECONDS;
  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    throw new PaddleSignatureError("stale_timestamp");
  }
  if (!input.secret) throw new PaddleSignatureError("invalid_signature");

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(input.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}:${input.body}`),
  );
  const expected = toHex(new Uint8Array(signature));
  if (!signatures.some((candidate) => constantTimeEqualHex(expected, candidate.toLowerCase()))) {
    throw new PaddleSignatureError("invalid_signature");
  }
  return { timestamp: timestampSeconds };
}

export type PaddleEventCategory =
  | "transaction_completed"
  | "adjustment"
  | "subscription_updated"
  | "subscription_canceled"
  | "ignored";

/** Which handler a Paddle event type goes to. */
export function classifyPaddleEvent(eventType: string): PaddleEventCategory {
  switch (eventType) {
    case "transaction.completed":
      return "transaction_completed";
    case "adjustment.created":
    case "adjustment.updated":
      return "adjustment";
    case "subscription.updated":
      return "subscription_updated";
    case "subscription.canceled":
      return "subscription_canceled";
    default:
      return "ignored";
  }
}

export type PaddleAdjustmentKind =
  | "refund"
  | "refund_reversed"
  | "dispute"
  | "dispute_won"
  | "ignored";

/**
 * Maps an adjustment to its ledger meaning. Only approved refunds reverse (pending approval or
 * rejected adjustments do not); chargebacks are reversible disputes and chargeback_reverse
 * restores what the chargeback took. Credits and warning-only adjustments are not payments.
 */
export function classifyPaddleAdjustment(adjustment: {
  action: string;
  status: string;
}): PaddleAdjustmentKind {
  switch (adjustment.action) {
    case "refund":
      if (adjustment.status === "approved") return "refund";
      if (adjustment.status === "rejected" || adjustment.status === "reversed") {
        return "refund_reversed";
      }
      return "ignored";
    case "chargeback":
      return "dispute";
    case "chargeback_reverse":
      return "dispute_won";
    default:
      return "ignored";
  }
}

/** Stable key for a Paddle customer's referral. */
export function paddleCustomerKey(customerId: string): string {
  return `paddle:${customerId}`;
}

/** Stable key for a Paddle payment (transaction). */
export function paddlePaymentKey(transactionId: string): string {
  return `paddle:${transactionId}`;
}

/** Parses Paddle's minor-unit string (e.g. "1000" for $10.00) into an integer. */
export function paddleAmountToMinor(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value !== "string" || !/^-?\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** Reads `custom_data.betterrewards_referral` from a Paddle transaction/subscription/customer. */
export function paddleClickId(customData: unknown): string | null {
  if (typeof customData !== "object" || customData === null || Array.isArray(customData)) {
    return null;
  }
  const value = Reflect.get(customData, "betterrewards_referral");
  return typeof value === "string" && /^clk_[0-9a-f]{32}$/.test(value) ? value : null;
}
