import { CLICK_METADATA_KEY, parseClickId } from "@betterrewards/core";
export {
  classifyDodoEvent,
  DODO_PROVIDER,
  DODO_REQUIRED_EVENTS,
  type DodoCustomer,
  type DodoDiscount,
  type DodoDispute,
  type DodoEventCategory,
  type DodoMetadata,
  type DodoPayment,
  type DodoProductCartItem,
  type DodoRefund,
  type DodoRequiredEvent,
  type DodoSubscription,
  type DodoWebhookEnvelope,
  dodoCustomerKey,
  dodoIdFromKey,
  dodoPaymentKey,
  verifyDodoWebhook,
  type VerifyDodoWebhookInput,
} from "./webhook";

/** First-party cookie holding the click id on the SaaS site's registrable domain. */
export const CLICK_COOKIE = "betterrewards_referral";

/**
 * Reads the click id from a Cookie header (same rule as `@betterrewards/stripe.readClickId`).
 * Dodo Payments integrates with the SDK on the merchant's server, so the cookie value is passed
 * into checkout metadata as `betterrewards_referral`.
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

/** Metadata to pass on a Dodo Payments payment / checkout session / subscription. */
export function referralMetadata(clickId: string | null | undefined): Record<string, string> {
  const parsed = parseClickId(clickId);
  return parsed ? { [CLICK_METADATA_KEY]: parsed } : {};
}

type CheckoutParams = {
  metadata?: Record<string, string>;
} & Record<string, unknown>;

/**
 * Adds the click id to Dodo Payments checkout session params (`metadata.betterrewards_referral`).
 * Dodo copies checkout metadata onto the payment (and subscription metadata is carried by
 * renewal payment webhooks), so renewals keep attributable without the cookie.
 */
export function withReferral<T extends CheckoutParams>(
  params: T,
  clickId: string | null | undefined,
): T {
  const metadata = referralMetadata(clickId);
  if (Object.keys(metadata).length === 0) return params;
  return {
    ...params,
    metadata: { ...params.metadata, ...metadata },
  };
}

/**
 * Adds `metadata_betterrewards_referral=<clickId>` to a Dodo Payments payment link URL: any
 * query parameter starting with `metadata_` becomes checkout metadata.
 * Docs: https://docs.dodopayments.com/api-reference/metadata
 */
export function withReferralLink(url: string, clickId: string | null | undefined): string {
  const parsed = parseClickId(clickId);
  if (!parsed) return url;
  const link = new URL(url);
  link.searchParams.set(`metadata_${CLICK_METADATA_KEY}`, parsed);
  return link.toString();
}
