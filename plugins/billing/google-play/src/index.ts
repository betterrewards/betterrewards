export {
  GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_PLAY_API_BASE,
  GOOGLE_PLAY_SCOPE,
  GooglePlayApiError,
  type GooglePlayBasePlan,
  type GooglePlayCatalogClient,
  type GooglePlayClient,
  type GooglePlayClientOptions,
  type GooglePlayDiscountOfferInput,
  type GooglePlayOfferState,
  type GooglePlayOfferSummary,
  type GooglePlaySubscriptionProduct,
  type GooglePlayMoney,
  type GooglePlayOrder,
  type GooglePlayOrderLineItem,
  type GooglePlayProductPurchase,
  type GooglePlayServiceAccount,
  type GooglePlaySubscriptionLineItem,
  type GooglePlaySubscriptionV2,
  type GooglePlayVoidedPurchase,
  type GooglePlayVoidedPurchasesRequest,
  type GooglePlayVoidedPurchasesResponse,
  createGooglePlayClient,
  createGoogleServiceAccountJwt,
  normalizeGooglePem,
  parseGooglePlayServiceAccountJson,
} from "./client";
export {
  GooglePlayRtdnError,
  type GooglePlayDeveloperNotification,
  type GooglePlayOneTimeProductNotification,
  type GooglePlaySubscriptionNotification,
  type GooglePlayTestNotification,
  type GooglePlayVoidedPurchaseNotification,
  type ParsedGooglePlayRtdn,
  parseGooglePlayPubSubEnvelope,
  verifyGooglePlayWebhookToken,
} from "./rtdn";

import type { GooglePlayMoney } from "./client";

/** Google Play Billing `obfuscatedAccountId` allows up to 64 characters. */
export const MAX_OBFUSCATED_ACCOUNT_ID_LENGTH = 64;

const ZERO_DECIMAL_CURRENCIES = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);

const THREE_DECIMAL_CURRENCIES = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

/** Subset of Google Play Real-Time Developer Notification (RTDN) subscription notification types. */
export const GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION = {
  RECOVERED: 1,
  RENEWED: 2,
  CANCELED: 3,
  PURCHASED: 4,
  ON_HOLD: 5,
  IN_GRACE_PERIOD: 6,
  RESTARTED: 7,
  REVOKED: 12,
  EXPIRED: 13,
} as const;

export const GOOGLE_PLAY_ONE_TIME_NOTIFICATION = {
  PURCHASED: 1,
  CANCELED: 2,
} as const;

/** Validates a Google Play `obfuscatedAccountId` (1..64 non-whitespace chars). */
export function isObfuscatedAccountId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_OBFUSCATED_ACCOUNT_ID_LENGTH &&
    !/\s/.test(value)
  );
}

/** Deterministic idempotency key for Google Play orders in `commission_entries.payment_key`. */
export function googlePlayPaymentKey(orderId: string): string {
  return `gplay:${orderId.trim()}`;
}

/** Deterministic customer key for Google Play subscriptions in `referrals.stripe_customer_id`. */
export function googlePlayCustomerKey(purchaseToken: string): string {
  return `gplay:${purchaseToken.trim()}`;
}

/**
 * Converts Google Play's `priceAmountMicros` (1/1,000,000 of major currency unit) into minor units
 * matching Stripe / ISO 4217 conventions (e.g. 9_990_000 USD -> 999 cents, 1_000_000_000 JPY -> 1000 yen).
 */
export function googlePlayMicrosToMinor(priceAmountMicros: number, currency = "usd"): number {
  const code = currency.trim().toLowerCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return Math.round(priceAmountMicros / 1_000_000);
  if (THREE_DECIMAL_CURRENCIES.has(code)) return Math.round(priceAmountMicros / 1_000);
  return Math.round(priceAmountMicros / 10_000);
}

/**
 * Converts a Google Play Subscriptions v2 Money object (`{ currencyCode, units, nanos }`)
 * into minor units (e.g. `{ currencyCode: "USD", units: "12", nanos: 990000000 }` -> `1299`).
 */
export function googlePlayMoneyToMinor(money: GooglePlayMoney): number {
  const units = Number(money.units ?? "0");
  const nanos = money.nanos ?? 0;
  if (!Number.isFinite(units) || !Number.isFinite(nanos)) return 0;
  const code = money.currencyCode.trim().toLowerCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) {
    return Math.round(units + nanos / 1_000_000_000);
  }
  if (THREE_DECIMAL_CURRENCIES.has(code)) {
    return Math.round(units * 1000 + nanos / 1_000_000);
  }
  return Math.round(units * 100 + nanos / 10_000_000);
}

/**
 * Maps a Google Play RTDN subscription notification code into a ledger action. REVOKED ends the
 * subscription: it names no order, and the refund that comes with it is reported, with its order,
 * by VOIDED_PURCHASE, voided purchases and the order's state.
 */
export function classifyGooglePlaySubscriptionNotification(
  notificationType: number,
): "earning" | "reversal" | "subscription_ended" | "ignore" {
  switch (notificationType) {
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED:
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RENEWED:
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RECOVERED:
      return "earning";
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.REVOKED:
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.EXPIRED:
      return "subscription_ended";
    default:
      return "ignore";
  }
}

/** Maps a Google Play RTDN one-time product notification code into a ledger action. */
export function classifyGooglePlayOneTimeNotification(
  notificationType: number,
): "earning" | "reversal" | "ignore" {
  switch (notificationType) {
    case GOOGLE_PLAY_ONE_TIME_NOTIFICATION.PURCHASED:
      return "earning";
    case GOOGLE_PLAY_ONE_TIME_NOTIFICATION.CANCELED:
      return "reversal";
    default:
      return "ignore";
  }
}
