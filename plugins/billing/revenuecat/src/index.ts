/** Custom RevenueCat subscriber attribute storing the betterrewards click id. */
export const REVENUECAT_ATTRIBUTE_KEY = "br_click_id";

const CLICK_ID_PATTERN = /^clk_[0-9a-f]{32}$/;

function isClickId(value: unknown): value is string {
  return typeof value === "string" && CLICK_ID_PATTERN.test(value);
}

export type RevenueCatSubscriberAttributes = Record<
  string,
  { value?: string | null; updated_at_ms?: number } | undefined
>;

/** Builds attributes to pass into `Purchases.setAttributes(...)`. */
export function revenueCatAttributes(clickId: string | null | undefined): Record<string, string> {
  return isClickId(clickId) ? { [REVENUECAT_ATTRIBUTE_KEY]: clickId } : {};
}

/** Extracts a valid `br_click_id` from a RevenueCat webhook's `subscriber_attributes`. */
export function extractRevenueCatClickId(
  attributes: RevenueCatSubscriberAttributes | null | undefined,
): string | null {
  const value = attributes?.[REVENUECAT_ATTRIBUTE_KEY]?.value;
  return isClickId(value) ? value : null;
}

/** Deterministic idempotency key for RevenueCat transactions in `commission_entries.payment_key`. */
export function revenueCatPaymentKey(transactionId: string): string {
  return `rc:${transactionId.trim()}`;
}

/** Maps a RevenueCat webhook event type into a ledger action. */
export function classifyRevenueCatEvent(
  eventType: string,
  cancelReason?: string | null,
): "earning" | "reversal" | "subscription_ended" | "ignore" {
  switch (eventType) {
    case "INITIAL_PURCHASE":
    case "RENEWAL":
    case "NON_RENEWING_PURCHASE":
      return "earning";
    case "CANCELLATION":
      return cancelReason === "CUSTOMER_SUPPORT" || cancelReason === "BILLING_ERROR"
        ? "reversal"
        : "ignore";
    case "EXPIRATION":
      return "subscription_ended";
    default:
      return "ignore";
  }
}
