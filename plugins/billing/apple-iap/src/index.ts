const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AppleNotificationType =
  | "SUBSCRIBED"
  | "DID_RENEW"
  | "ONE_TIME_CHARGE"
  | "REFUND"
  | "REVOKE"
  | "EXPIRED";

export type AppleTransactionSummary = {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  /** StoreKit 2 UUID passed at purchase time. */
  appAccountToken?: string;
  /** App Store Offer Code / promotional offer identifier, when redeemed. */
  offerIdentifier?: string;
  /** Price in milliunits as returned by Apple JWS (e.g. 9990 for $9.99). */
  priceMilliunits: number;
  currency: string;
  environment: "Production" | "Sandbox";
};

/** Validates a StoreKit 2 `appAccountToken` UUID. */
export function isAppAccountToken(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** Deterministic idempotency key for Apple transactions in `commission_entries.payment_key`. */
export function applePaymentKey(transactionId: string): string {
  return `apple:${transactionId.trim()}`;
}

/** Converts Apple's milliunit price (1/1000 of major unit) into minor units (cents). */
export function appleMilliunitsToMinor(priceMilliunits: number): number {
  return Math.round(priceMilliunits / 10);
}

/** Maps an App Store Server Notification V2 type into a ledger action. */
export function classifyAppleNotification(
  notificationType: string,
): "earning" | "reversal" | "subscription_ended" | "ignore" {
  switch (notificationType) {
    case "SUBSCRIBED":
    case "DID_RENEW":
    case "ONE_TIME_CHARGE":
      return "earning";
    case "REFUND":
    case "REVOKE":
      return "reversal";
    case "EXPIRED":
      return "subscription_ended";
    default:
      return "ignore";
  }
}
