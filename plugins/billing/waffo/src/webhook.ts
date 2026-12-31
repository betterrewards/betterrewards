import { createHash } from "node:crypto";
import { parseMajorUnits } from "@betterrewards/core";
import { importRsaKey } from "./keys";

/**
 * Waffo Pancake webhook verification and payload helpers.
 *
 * Every delivery carries `x-waffo-signature: t=<ms>,v1=<Base64 RSA-SHA256 of "<t>.<raw body>">`,
 * signed with Waffo's own key: one key pair per environment for the whole platform, no secret per
 * merchant. A valid signature therefore only proves that Waffo sent the event, for any merchant:
 * the receiver must also check that `storeId` is its own store.
 */

export const WAFFO_PROVIDER = "waffo" as const;
export const WAFFO_SIGNATURE_HEADER = "x-waffo-signature";

export type WaffoEnvironment = "test" | "prod";
export type WaffoPublicKeys = Record<WaffoEnvironment, string>;

/** Waffo's platform keys, as published in its official SDK (`@waffo/pancake-ts` 0.30.0). */
export const WAFFO_PUBLIC_KEYS: WaffoPublicKeys = {
  test: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxnmRY6yMMA3lVqmAU6ZG
b1sjL/+r/z6E+ZjkXaDAKiqOhk9rpazni0bNsGXwmftTPk9jy2wn+j6JHODD/WH/
SCnSfvKkLIjy4Hk7BuCgB174C0ydan7J+KgXLkOwgCAxxB68t2tezldwo74ZpXgn
F49opzMvQ9prEwIAWOE+kV9iK6gx/AckSMtHIHpUesoPDkldpmFHlB2qpf1vsFTZ
5kD6DmGl+2GIVK01aChy2lk8pLv0yUMu18v44sLkO5M44TkGPJD9qG09wrvVG2wp
OTVCn1n5pP8P+HRLcgzbUB3OlZVfdFurn6EZwtyL4ZD9kdkQ4EZE/9inKcp3c1h4
xwIDAQAB
-----END PUBLIC KEY-----`,
  prod: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAz+xApdTIb4ua+DgZKQ54
iBsD82ybyhGCLRETONW4Jgbb3A8DUM1LqBk6r/CmTOCHqLalTQHNigvP3R5zkDNX
iRJz6gA4MJ/+8K0+mnEE2RISQzN+Qu65TNd6svb+INm/kMaftY4uIXr6y6kchtTJ
dwnQhcKdAL2v7h7IFnkVelQsKxDdb2PqX8xX/qwd01iXvMcpCCaXovUwZsxH2QN5
ZKBTseJivbhUeyJCco4fdUyxOMHe2ybCVhyvim2uxAl1nkvL5L8RCWMCAV55LLo0
9OhmLahz/DYNu13YLVP6dvIT09ZFBYU6Owj1NxdinTynlJCFS9VYwBgmftosSE1U
dwIDAQAB
-----END PUBLIC KEY-----`,
};

/** Retries keep the first delivery's timestamp, so old ones are accepted (as in Waffo's SDK). */
const MAX_AGE_MS = 45 * 60 * 1000;
const MAX_AHEAD_MS = 60 * 1000;

/** The events whose payloads this integration consumes. */
export const WAFFO_REQUIRED_EVENTS = [
  "order.completed",
  "subscription.activated",
  "subscription.payment_succeeded",
  "subscription.canceled",
  "refund.succeeded",
  "chargeback.filed",
  "chargeback.updated",
] as const;

export type WaffoEventCategory =
  | "payment"
  | "subscription_activated"
  | "subscription_ended"
  | "refund"
  | "dispute_filed"
  | "dispute_updated"
  | "ignored";

const WAFFO_EVENT_CATEGORIES: Record<
  (typeof WAFFO_REQUIRED_EVENTS)[number],
  Exclude<WaffoEventCategory, "ignored">
> = {
  "order.completed": "payment",
  "subscription.activated": "subscription_activated",
  "subscription.payment_succeeded": "payment",
  "subscription.canceled": "subscription_ended",
  "refund.succeeded": "refund",
  "chargeback.filed": "dispute_filed",
  "chargeback.updated": "dispute_updated",
};

export function classifyWaffoEventType(type: string): WaffoEventCategory {
  const known = WAFFO_REQUIRED_EVENTS.find((event) => event === type);
  return known ? WAFFO_EVENT_CATEGORIES[known] : "ignored";
}

export class WaffoWebhookError extends Error {
  readonly code: "invalid_signature";

  constructor(message: string) {
    super(message);
    this.name = "WaffoWebhookError";
    this.code = "invalid_signature";
  }
}

/**
 * Verifies `x-waffo-signature` and says which environment's key signed the delivery. Both are
 * tried because the dashboard's test events are always signed with the test key, also on a live
 * store. Throws a typed error on a missing, malformed, stale or wrong signature.
 */
export async function verifyWaffoWebhook(input: {
  headers: Headers | Record<string, string | undefined>;
  body: string;
  publicKeys?: WaffoPublicKeys;
  now?: Date;
}): Promise<WaffoEnvironment> {
  const header =
    input.headers instanceof Headers
      ? input.headers.get(WAFFO_SIGNATURE_HEADER)
      : Object.entries(input.headers).find(
          ([name]) => name.toLowerCase() === WAFFO_SIGNATURE_HEADER,
        )?.[1];
  if (!header) throw new WaffoWebhookError("Missing Waffo signature");
  const timestamp = /(?:^|,)\s*t=(\d+)/.exec(header)?.[1];
  const signature = /(?:^|,)\s*v1=([A-Za-z0-9+/]+=*)/.exec(header)?.[1];
  if (!timestamp || !signature) throw new WaffoWebhookError("Malformed Waffo signature");

  const age = (input.now ?? new Date()).getTime() - Number(timestamp);
  if (age > MAX_AGE_MS || age < -MAX_AHEAD_MS) {
    throw new WaffoWebhookError("Stale Waffo signature");
  }

  const keys = input.publicKeys ?? WAFFO_PUBLIC_KEYS;
  const signed = new TextEncoder().encode(`${timestamp}.${input.body}`);
  const signatureBytes = Uint8Array.from(Buffer.from(signature, "base64"));
  for (const environment of ["prod", "test"] as const) {
    const key = await importRsaKey(keys[environment], "verify");
    if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signatureBytes, signed)) {
      return environment;
    }
  }
  throw new WaffoWebhookError("Invalid Waffo signature");
}

// ---------------------------------------------------------------------------------------------
// Structural payload types (only the fields this integration reads)

/** Amounts are display strings in major units: "15.20" USD, "4500" JPY. */
export type WaffoAmountBreakdown = {
  total?: string | null;
  subtotal?: string | null;
  taxAmount?: string | null;
  listTotal?: string | null;
  discountAmount?: string | null;
};

export type WaffoChargeback = {
  chargebackId?: string | null;
  /** FIRST_CYCLE or SECOND_CYCLE; an open set, like `status`. */
  lifeCycle?: string | null;
  status?: string | null;
  previousStatus?: string | null;
  disputedAmount?: string | null;
  currency?: string | null;
};

export type WaffoEventData = {
  orderId?: string | null;
  buyerEmail?: string | null;
  currency?: string | null;
  orderMetadata?: Record<string, unknown> | null;
  productName?: string | null;
  amount?: string | null;
  /** Payment events: what the customer was charged, tax included. */
  chargedAmount?: string | null;
  /** Payment events: what was expected after any discount, with its tax. */
  listPrice?: WaffoAmountBreakdown | null;
  paymentId?: string | null;
  paymentTimestamp?: string | null;
  /** Refund events. */
  refundedAmount?: string | null;
  originalChargedAmount?: string | null;
  originalPayment?: WaffoAmountBreakdown | null;
  refundReason?: string | null;
  /** `chargeback.*` events. */
  chargeback?: WaffoChargeback | null;
};

export type WaffoWebhookEvent = {
  /** The entity the event is about (payment, order, refund, chargeback case). */
  id: string;
  timestamp: string;
  eventType: string;
  /** Unique per occurrence within an `eventType`. */
  eventId: string;
  storeId: string;
  mode: WaffoEnvironment;
  data: WaffoEventData;
};

/** The dashboard's "Send Test Event": sample data with no payment behind it. */
export function isWaffoTestEvent(data: WaffoEventData): boolean {
  return data.productName?.startsWith("[TEST]") === true;
}

// ---------------------------------------------------------------------------------------------
// Keys and amount helpers

/**
 * Referral customer key for a Waffo customer, from their email address or their customer id.
 * Waffo identifies a customer by email: its `cus_…` id is that address in Base64, so neither is
 * stored; the key is a hash of it. Null when the value is neither.
 */
export function waffoCustomerKey(emailOrCustomerId: string): string | null {
  const value = emailOrCustomerId.trim();
  const email = value.startsWith("cus_")
    ? Buffer.from(value.slice(4), "base64").toString("utf8")
    : value;
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  const hash = createHash("sha256").update(`waffo:${email.toLowerCase()}`).digest("hex");
  return `waffo:${hash.slice(0, 32)}`;
}

/** Idempotency key for one Waffo payment (one-time order, first subscription charge, renewal). */
export function waffoPaymentKey(paymentId: string): string {
  return `waffo:${paymentId}`;
}

/** A free trial has no payment yet; its zero-value event still locks the referral. */
export function waffoTrialPaymentKey(orderId: string): string {
  return `waffo:trial:${orderId}`;
}

/** Dedupe key for an inbound event: `eventId` is only unique within its `eventType`. */
export function waffoEventKey(eventType: string, eventId: string): string {
  return `waffo:${eventType}:${eventId}`;
}

/** A display amount in minor units; null when it is absent or not an amount. */
export function waffoAmountMinor(
  value: string | null | undefined,
  currency: string,
): number | null {
  if (!value) return null;
  // "4500.00" JPY: zeros past the currency's own decimals are only formatting.
  return parseMajorUnits(value, currency) ?? parseMajorUnits(value.replace(/\.0+$/, ""), currency);
}

/** The tax inside `amount`, when the tax is known for another total of the same payment. */
function taxShare(amount: number, tax: number, total: number): number {
  if (tax <= 0 || total <= 0) return 0;
  return Math.min(amount, Math.round((amount * tax) / total));
}

/** What a payment event charged and the tax inside it; null when it names no amount. */
export function waffoPaymentAmounts(
  data: WaffoEventData,
  currency: string,
): { grossMinor: number; taxMinor: number } | null {
  const total = waffoAmountMinor(data.listPrice?.total, currency);
  const gross =
    waffoAmountMinor(data.chargedAmount, currency) ??
    waffoAmountMinor(data.amount, currency) ??
    total;
  if (gross === null) return null;
  // The tax is of the expected total; a prorated plan change charges less than that.
  const tax = waffoAmountMinor(data.listPrice?.taxAmount, currency) ?? 0;
  return { grossMinor: gross, taxMinor: taxShare(gross, tax, total ?? gross) };
}

/**
 * A refund without its tax, of the payment without its tax. Refunds carry the tax-inclusive
 * amount, so its tax share scales with it; a refund of the whole charge (or, as the test
 * environment has reported, of more than it) is the whole net payment. Null when an amount is
 * missing.
 */
export function waffoRefundAmounts(
  data: WaffoEventData,
  currency: string,
): { netRefundMinor: number; netPaidMinor: number } | null {
  const refunded =
    waffoAmountMinor(data.refundedAmount, currency) ?? waffoAmountMinor(data.amount, currency);
  const total = waffoAmountMinor(data.originalPayment?.total, currency);
  const charged = waffoAmountMinor(data.originalChargedAmount, currency) ?? total;
  if (refunded === null || charged === null || charged <= 0) return null;
  const tax = waffoAmountMinor(data.originalPayment?.taxAmount, currency) ?? 0;
  const netPaid = charged - taxShare(charged, tax, total ?? charged);
  return {
    netRefundMinor:
      refunded >= charged ? netPaid : Math.min(netPaid, Math.round((netPaid * refunded) / charged)),
    netPaidMinor: netPaid,
  };
}

/** Whether a chargeback's status means the money came back to the merchant. */
export function waffoDisputeReturned(status: string | null | undefined): boolean {
  return ["WON", "WITHDRAWN", "SETTLED"].includes(status?.trim().toUpperCase() ?? "");
}
