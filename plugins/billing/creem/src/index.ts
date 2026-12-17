import { CLICK_METADATA_KEY, parseClickId } from "@betterrewards/core";

export {
  classifyCreemEventType,
  computeCreemSignature,
  CREEM_PROVIDER,
  CREEM_REQUIRED_EVENTS,
  CREEM_SIGNATURE_HEADER,
  CreemWebhookError,
  creemCustomerKey,
  creemEnvironment,
  creemEventKey,
  creemNetPaidMinor,
  creemNetReversalMinor,
  creemPaymentKey,
  creemTrialPaymentKey,
  verifyCreemWebhookSignature,
  type CreemCheckout,
  type CreemCustomer,
  type CreemDiscount,
  type CreemDispute,
  type CreemEventCategory,
  type CreemMetadata,
  type CreemOrder,
  type CreemProduct,
  type CreemRefund,
  type CreemSubscription,
  type CreemSubscriptionItem,
  type CreemTransaction,
  type CreemWebhookEvent,
} from "./webhook";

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

/** Metadata to attach to a Creem customer or checkout creation (`metadata` field). */
export function referralMetadata(clickId: string | null | undefined): Record<string, string> {
  const parsed = parseClickId(clickId);
  return parsed ? { [CLICK_METADATA_KEY]: parsed } : {};
}

type CreemCheckoutParams = {
  metadata?: Record<string, unknown>;
} & Record<string, unknown>;

/**
 * Adds the click id to Creem checkout parameters (`metadata.betterrewards_referral`). Creem
 * copies checkout metadata onto the resulting subscription, so renewals keep the attribution
 * without the cookie.
 */
export function withReferral<T extends CreemCheckoutParams>(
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
