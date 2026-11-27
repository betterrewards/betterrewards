/** Google Play Billing `obfuscatedAccountId` allows up to 64 characters. */
export const MAX_OBFUSCATED_ACCOUNT_ID_LENGTH = 64;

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

export type GooglePlayPurchaseSummary = {
  orderId: string;
  purchaseToken: string;
  linkedPurchaseToken?: string;
  productId: string;
  obfuscatedExternalAccountId?: string;
  priceAmountMicros: number;
  priceCurrencyCode: string;
};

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

/** Converts Google Play's `priceAmountMicros` (1/1,000,000 of major unit) into minor units (cents). */
export function googlePlayMicrosToMinor(priceAmountMicros: number): number {
  return Math.round(priceAmountMicros / 10_000);
}

/** Maps a Google Play RTDN subscription notification code into a ledger action. */
export function classifyGooglePlaySubscriptionNotification(
  notificationType: number,
): "earning" | "reversal" | "subscription_ended" | "ignore" {
  switch (notificationType) {
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED:
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RENEWED:
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RECOVERED:
      return "earning";
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.REVOKED:
      return "reversal";
    case GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.EXPIRED:
      return "subscription_ended";
    default:
      return "ignore";
  }
}
