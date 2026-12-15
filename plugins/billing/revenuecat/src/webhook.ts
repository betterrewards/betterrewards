import { timingSafeEqual } from "node:crypto";
import { currencyExponent } from "@betterrewards/core";

export const REVENUECAT_REFERRAL_ATTRIBUTE = "betterrewards_referral";

const CLICK_ID_PATTERN = /^clk_[0-9a-f]{32}$/;

export type RevenueCatSubscriberAttribute = {
  value: string | null;
  updated_at_ms?: number;
};

export type RevenueCatEvent = {
  id: string;
  type: string;
  app_id?: string | null;
  app_user_id?: string | null;
  original_app_user_id?: string | null;
  aliases?: string[];
  product_id?: string | null;
  entitlement_id?: string | null;
  entitlement_ids?: string[] | null;
  period_type?: string | null;
  purchased_at_ms?: number | null;
  expiration_at_ms?: number | null;
  event_timestamp_ms?: number | null;
  environment?: string | null;
  store?: string | null;
  country_code?: string | null;
  currency?: string | null;
  price?: number | null;
  price_in_purchased_currency?: number | null;
  takehome_percentage?: number | null;
  commission_percentage?: number | null;
  tax_percentage?: number | null;
  is_trial_conversion?: boolean | null;
  transaction_id?: string | null;
  original_transaction_id?: string | null;
  cancel_reason?: string | null;
  subscriber_attributes?: Record<string, RevenueCatSubscriberAttribute> | null;
};

export type RevenueCatWebhookPayload = {
  api_version: string;
  event: RevenueCatEvent;
};

export type RevenueCatAction =
  | "test"
  | "earning"
  | "reversal"
  | "refund_reversed"
  | "subscription_ended"
  | "ignore";

export class RevenueCatWebhookError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RevenueCatWebhookError";
    this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies the RevenueCat `Authorization` header in constant time.
 * Accepts either the raw secret (`<secret>`) or `Bearer <secret>` so owners can paste either form
 * into RevenueCat's Authorization header field.
 */
export function verifyRevenueCatAuthHeader(request: Request, expectedSecret: string): boolean {
  const secret = expectedSecret.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization")?.trim() ?? "";
  if (!header) return false;
  if (timingSafeStringEqual(header, secret)) return true;
  if (header.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    return token.length > 0 && timingSafeStringEqual(token, secret);
  }
  return false;
}

/** Parses and validates an inbound RevenueCat webhook JSON body. */
export function parseRevenueCatWebhook(rawBody: string): RevenueCatWebhookPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new RevenueCatWebhookError("invalid_json", "RevenueCat webhook body is not valid JSON");
  }
  if (!isRecord(parsed) || !isRecord(parsed.event)) {
    throw new RevenueCatWebhookError("missing_event", "RevenueCat webhook payload missing event");
  }
  const ev = parsed.event;
  const id = optionalString(ev.id);
  const type = optionalString(ev.type);
  if (!id || !type) {
    throw new RevenueCatWebhookError(
      "invalid_event",
      "RevenueCat webhook event must include id and type",
    );
  }

  let subscriberAttributes: Record<string, RevenueCatSubscriberAttribute> | null = null;
  if (isRecord(ev.subscriber_attributes)) {
    subscriberAttributes = {};
    for (const [key, entry] of Object.entries(ev.subscriber_attributes)) {
      if (isRecord(entry)) {
        subscriberAttributes[key] = {
          value: optionalString(entry.value),
          updated_at_ms: optionalNumber(entry.updated_at_ms) ?? undefined,
        };
      }
    }
  }

  const aliases = Array.isArray(ev.aliases)
    ? ev.aliases.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : undefined;

  return {
    api_version: optionalString(parsed.api_version) ?? "1.0",
    event: {
      id,
      type: type.toUpperCase(),
      app_id: optionalString(ev.app_id),
      app_user_id: optionalString(ev.app_user_id),
      original_app_user_id: optionalString(ev.original_app_user_id),
      aliases,
      product_id: optionalString(ev.product_id),
      entitlement_id: optionalString(ev.entitlement_id),
      entitlement_ids: Array.isArray(ev.entitlement_ids)
        ? ev.entitlement_ids.filter((item): item is string => typeof item === "string")
        : null,
      period_type: optionalString(ev.period_type),
      purchased_at_ms: optionalNumber(ev.purchased_at_ms),
      expiration_at_ms: optionalNumber(ev.expiration_at_ms),
      event_timestamp_ms: optionalNumber(ev.event_timestamp_ms),
      environment: optionalString(ev.environment)?.toUpperCase() ?? null,
      store: optionalString(ev.store)?.toUpperCase() ?? null,
      country_code: optionalString(ev.country_code),
      currency: optionalString(ev.currency)?.toLowerCase() ?? null,
      price: optionalNumber(ev.price),
      price_in_purchased_currency: optionalNumber(ev.price_in_purchased_currency),
      takehome_percentage: optionalNumber(ev.takehome_percentage),
      commission_percentage: optionalNumber(ev.commission_percentage),
      tax_percentage: optionalNumber(ev.tax_percentage),
      is_trial_conversion:
        typeof ev.is_trial_conversion === "boolean" ? ev.is_trial_conversion : null,
      transaction_id: optionalString(ev.transaction_id),
      original_transaction_id: optionalString(ev.original_transaction_id),
      cancel_reason: optionalString(ev.cancel_reason)?.toUpperCase() ?? null,
      subscriber_attributes: subscriberAttributes,
    },
  };
}

/** Classifies a RevenueCat event into a ledger action. */
export function classifyRevenueCatEvent(event: RevenueCatEvent): RevenueCatAction {
  switch (event.type) {
    case "TEST":
      return "test";
    case "INITIAL_PURCHASE":
    case "RENEWAL":
    case "NON_RENEWING_PURCHASE":
      return "earning";
    case "CANCELLATION": {
      // RevenueCat signals refunds via CANCELLATION with cancel_reason = CUSTOMER_SUPPORT
      // (and/or negative price). Regular UNSUBSCRIBE cancellations only stop auto-renew.
      const amount = event.price_in_purchased_currency ?? event.price ?? 0;
      if (event.cancel_reason === "CUSTOMER_SUPPORT" || amount < 0) {
        return "reversal";
      }
      return "ignore";
    }
    case "REFUND_REVERSED":
      return "refund_reversed";
    case "EXPIRATION":
      return "subscription_ended";
    default:
      return "ignore";
  }
}

/** True when the event came from Sandbox or RevenueCat's Test Store. */
export function isRevenueCatSandboxEvent(event: RevenueCatEvent): boolean {
  return event.environment === "SANDBOX" || event.store === "TEST_STORE";
}

/** Extracts a valid BetterRewards click id from `subscriber_attributes.betterrewards_referral`. */
export function extractRevenueCatClickId(event: RevenueCatEvent): string | null {
  return extractRevenueCatReferral(event)?.clickId ?? null;
}

/**
 * The referral attribute with when it was set (`updated_at_ms`, absent in older payloads): the
 * app sets it when the user takes up a link or code, so it says when the click was claimed.
 */
export function extractRevenueCatReferral(
  event: RevenueCatEvent,
): { clickId: string; updatedAt: Date | null } | null {
  const attribute = event.subscriber_attributes?.[REVENUECAT_REFERRAL_ATTRIBUTE];
  const raw = attribute?.value?.trim();
  if (!raw || !CLICK_ID_PATTERN.test(raw)) return null;
  const at = attribute?.updated_at_ms;
  return { clickId: raw, updatedAt: typeof at === "number" && at > 0 ? new Date(at) : null };
}

/** Extracts `$email` from RevenueCat subscriber attributes for self-referral checks. */
export function extractRevenueCatCustomerEmail(event: RevenueCatEvent): string | null {
  return event.subscriber_attributes?.$email?.value?.trim() || null;
}

/** Converts a RevenueCat major-unit decimal price into ISO minor units (e.g. $4.99 -> 499, ¥500 -> 500). */
export function revenueCatAmountToMinor(amount: number, currency: string): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(Math.abs(amount) * 10 ** currencyExponent(currency));
}

/** Primary referral customer key for a RevenueCat subscriber/subscription. */
export function revenueCatCustomerKey(event: RevenueCatEvent): string {
  if (event.original_transaction_id) return `rc:${event.original_transaction_id}`;
  const userId = event.original_app_user_id ?? event.app_user_id ?? event.id;
  return `rc_user:${userId}`;
}

/** All candidate referral keys to match an existing referred customer across aliases, renewals, and App Store. */
export function revenueCatCandidateCustomerKeys(event: RevenueCatEvent): string[] {
  const keys = new Set<string>();
  if (event.original_transaction_id) {
    keys.add(`rc:${event.original_transaction_id}`);
    if (event.store === "APP_STORE") {
      keys.add(`apple:${event.original_transaction_id}`);
    }
  }
  if (event.original_app_user_id) keys.add(`rc_user:${event.original_app_user_id}`);
  if (event.app_user_id) keys.add(`rc_user:${event.app_user_id}`);
  for (const alias of event.aliases ?? []) {
    keys.add(`rc_user:${alias}`);
  }
  return [...keys];
}

/** Idempotent ledger payment key for a RevenueCat transaction. */
export function revenueCatPaymentKey(event: RevenueCatEvent): string {
  if (event.transaction_id) return `rc:${event.transaction_id}`;
  return `rc_evt:${event.id}`;
}
