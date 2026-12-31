import { CLICK_METADATA_KEY, parseClickId } from "@betterrewards/core";

export {
  classifyWaffoEventType,
  isWaffoTestEvent,
  verifyWaffoWebhook,
  WAFFO_PROVIDER,
  WAFFO_PUBLIC_KEYS,
  WAFFO_REQUIRED_EVENTS,
  WAFFO_SIGNATURE_HEADER,
  waffoAmountMinor,
  waffoCustomerKey,
  waffoDisputeReturned,
  waffoEventKey,
  waffoPaymentAmounts,
  waffoPaymentKey,
  waffoRefundAmounts,
  waffoTrialPaymentKey,
  WaffoWebhookError,
  type WaffoAmountBreakdown,
  type WaffoChargeback,
  type WaffoEnvironment,
  type WaffoEventCategory,
  type WaffoEventData,
  type WaffoPublicKeys,
  type WaffoWebhookEvent,
} from "./webhook";
export { importRsaKey, rsaKeyBytes } from "./keys";

/** First-party cookie holding the click id on the SaaS site's registrable domain. */
export const CLICK_COOKIE = "betterrewards_referral";

/**
 * Reads the click id from a Cookie header. Same semantics as `@betterrewards/stripe`'s
 * `readClickId`, so the integrating site uses one parser for every web provider.
 */
export function readClickId(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== CLICK_COOKIE) continue;
    const value = decodeURIComponent(part.slice(index + 1).trim());
    return parseClickId(value);
  }
  return null;
}

/** Metadata to attach to a Waffo Pancake checkout session (`metadata` field). */
export function referralMetadata(clickId: string | null | undefined): Record<string, string> {
  const parsed = parseClickId(clickId);
  return parsed ? { [CLICK_METADATA_KEY]: parsed } : {};
}

type WaffoCheckoutParams = {
  metadata?: Record<string, string>;
} & Record<string, unknown>;

/**
 * Adds the click id to checkout session parameters (`metadata.betterrewards_referral`). Waffo
 * keeps the metadata on the order and repeats it in every webhook about it, so renewals keep the
 * attribution without the cookie. The session must be created with the merchant's API key: a
 * session created with a store slug drops `metadata`.
 */
export function withReferral<T extends WaffoCheckoutParams>(
  params: T,
  clickId: string | null | undefined,
): T {
  const parsed = parseClickId(clickId);
  if (!parsed) return params;
  return {
    ...params,
    metadata: { ...params.metadata, [CLICK_METADATA_KEY]: parsed },
  };
}
