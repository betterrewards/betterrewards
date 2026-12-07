import type { AppleDecodedTransaction } from "./jws";

export {
  APPLE_PRODUCTION_API_BASE,
  APPLE_SANDBOX_API_BASE,
  AppleAppStoreApiError,
  type AppleApiCredentials,
  type AppleAppStoreClient,
  type AppleAppStoreClientOptions,
  type AppleAuthCheckResult,
  type AppleNotificationHistoryItem,
  type AppleNotificationHistoryRequest,
  type AppleNotificationHistoryResponse,
  type AppleTestNotificationResponse,
  type AppleTestNotificationStatusResponse,
  type AppleTransactionInfoResponse,
  createAppleApiJwt,
  createAppleAppStoreClient,
  normalizePem,
} from "./client";
export {
  APPLE_ROOT_CA_FINGERPRINTS,
  AppleJwsVerificationError,
  type AppleDecodedRenewalInfo,
  type AppleDecodedTransaction,
  type AppleEnvironment,
  type AppleNotificationData,
  type AppleNotificationPayload,
  type VerifiedAppleNotification,
  type VerifyAppleJwsOptions,
  type VerifyAppleNotificationOptions,
  verifyAppleJws,
  verifyAppleNotificationV2,
  verifyAppleRenewalInfoJws,
  verifyAppleTransactionJws,
} from "./jws";
export {
  APP_STORE_CONNECT_API_BASE,
  AppStoreConnectApiError,
  type AppStoreConnectClient,
  type AppStoreConnectClientOptions,
  type AppStoreConnectCredentials,
  type AppStoreIntroductoryOffer,
  type AppStoreIntroductoryOfferInput,
  type AppStoreNotificationUrls,
  type AppStoreOfferDuration,
  type AppStoreOfferMode,
  type AppStorePrice,
  type AppStorePricePoint,
  type AppStoreSubscription,
  type AppStoreSubscriptionPeriod,
  createAppStoreConnectClient,
  createAppStoreConnectJwt,
} from "./connect";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLICK_ID_PATTERN = /^clk_([0-9a-f]{32})$/;

/** ISO 4217 zero-decimal currencies (1 minor unit = 1 major unit = 1000 milliunits). */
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

/** ISO 4217 three-decimal currencies (1 minor unit = 1/1000 major unit = 1 milliunit). */
const THREE_DECIMAL_CURRENCIES = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

export type AppleNotificationType =
  | "TEST"
  | "SUBSCRIBED"
  | "DID_RENEW"
  | "ONE_TIME_CHARGE"
  | "REFUND"
  | "REVOKE"
  | "EXPIRED";

export type AppleNotificationAction =
  | "test"
  | "earning"
  | "reversal"
  | "refund_reversed"
  | "subscription_ended"
  | "ignore";

/** Validates a StoreKit 2 `appAccountToken` UUID. */
export function isAppAccountToken(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/**
 * Losslessly converts a betterrewards `clickId` (`clk_<32 hex>`) into a lowercase UUID
 * suitable for StoreKit 2 `Product.PurchaseOption.appAccountToken(UUID)`.
 */
export function clickIdToAppAccountToken(clickId: string): string | null {
  const match = CLICK_ID_PATTERN.exec(clickId.trim());
  const hex = match?.[1];
  if (!hex) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Reverses a StoreKit 2 `appAccountToken` UUID back into a betterrewards `clickId` (`clk_<32 hex>`).
 * Returns null if `token` is not a valid UUID.
 */
export function appAccountTokenToClickId(token: string): string | null {
  const trimmed = token.trim();
  if (!isAppAccountToken(trimmed)) return null;
  return `clk_${trimmed.replaceAll("-", "").toLowerCase()}`;
}

/** Deterministic idempotency key for Apple transactions in `commission_entries.payment_key`. */
export function applePaymentKey(transactionId: string): string {
  return `apple:${transactionId.trim()}`;
}

/** Deterministic customer key for Apple subscriptions/purchases in `referrals.stripe_customer_id`. */
export function appleCustomerKey(originalTransactionId: string): string {
  return `apple:${originalTransactionId.trim()}`;
}

/**
 * Converts Apple's milliunit price (1/1000 of major currency unit) into minor units matching
 * Stripe / ISO 4217 conventions (e.g. 9990 USD -> 999 cents, 1000000 JPY -> 1000 yen).
 */
export function appleMilliunitsToMinor(priceMilliunits: number, currency = "usd"): number {
  const code = currency.trim().toLowerCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return Math.round(priceMilliunits / 1000);
  if (THREE_DECIMAL_CURRENCIES.has(code)) return Math.round(priceMilliunits);
  return Math.round(priceMilliunits / 10);
}

/** Maps an App Store Server Notification V2 type (and subtype) into a ledger action. */
export function classifyAppleNotification(
  notificationType: string,
  subtype?: string,
): AppleNotificationAction {
  switch (notificationType) {
    case "TEST":
      return "test";
    case "SUBSCRIBED":
    case "DID_RENEW":
    case "ONE_TIME_CHARGE":
    case "OFFER_REDEEMED":
      return "earning";
    case "REFUND":
    case "REVOKE":
      return "reversal";
    // Apple took a refund back after the customer disputed it: the money is the developer's again.
    case "REFUND_REVERSED":
      return "refund_reversed";
    case "EXPIRED":
      return "subscription_ended";
    // An upgrade takes effect at once: a new billing period, paid by the transaction it carries
    // (the unused part of the old one is refunded to the customer by Apple, prorated). A
    // downgrade waits for the next renewal, which DID_RENEW reports.
    case "DID_CHANGE_RENEWAL_PREF":
      return subtype === "UPGRADE" ? "earning" : "ignore";
    default:
      return "ignore";
  }
}

/**
 * Classifies a verified Apple `signedTransactionInfo` (from `Get Transaction Info`) into a
 * ledger action: Family Sharing copies are ignored, revoked/refunded transactions trigger a
 * reversal, and purchased/renewed transactions trigger earning/trial attribution.
 */
export function classifyAppleTransaction(
  transaction: Pick<AppleDecodedTransaction, "inAppOwnershipType" | "revocationDate">,
): "earning" | "reversal" | "ignore" {
  if (transaction.inAppOwnershipType === "FAMILY_SHARED") return "ignore";
  if (typeof transaction.revocationDate === "number") return "reversal";
  return "earning";
}
