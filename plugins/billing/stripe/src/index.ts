export { classifyStripeEventType, HANDLED_STRIPE_EVENTS, type StripeEventCategory } from "./events";

/** First-party cookie holding the click id on the SaaS site's registrable domain. */
export const CLICK_COOKIE = "betterrewards_referral";
/** Stripe metadata key, on the customer, PaymentIntent and Checkout Sessions. */
export const CLICK_METADATA_KEY = "betterrewards_referral";

const CLICK_ID = /^clk_[0-9a-f]{32}$/;

function isClickId(value: unknown): value is string {
  return typeof value === "string" && CLICK_ID.test(value);
}

// Server-side helpers for the SaaS that embeds betterrewards. They only shape Stripe
// parameters (no Stripe dependency): pass the results to your own Stripe client.

/** Reads the click id from a Cookie header (e.g. request.headers.get("cookie")). */
export function readClickId(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== CLICK_COOKIE) continue;
    const value = decodeURIComponent(part.slice(index + 1).trim());
    return isClickId(value) ? value : null;
  }
  return null;
}

/**
 * Metadata to attach to a Stripe customer at signup (`stripe.customers.create({ metadata })`)
 * or a standalone PaymentIntent (`stripe.paymentIntents.create({ metadata })`).
 */
export function referralMetadata(clickId: string | null | undefined): Record<string, string> {
  return isClickId(clickId) ? { [CLICK_METADATA_KEY]: clickId } : {};
}

type CheckoutParams = {
  mode?: string;
  client_reference_id?: string;
  metadata?: Record<string, string>;
  subscription_data?: { metadata?: Record<string, string> } & Record<string, unknown>;
} & Record<string, unknown>;

/**
 * Adds the click id to Checkout Session params: `client_reference_id` (unless you already use
 * it) and `metadata.betterrewards_referral`, plus the subscription's metadata in subscription mode.
 * Once the customer is attributed, renewals are attributed without the cookie.
 */
export function withReferral<T extends CheckoutParams>(
  params: T,
  clickId: string | null | undefined,
): T {
  if (!isClickId(clickId)) return params;
  const metadata = { ...params.metadata, [CLICK_METADATA_KEY]: clickId };
  return {
    ...params,
    client_reference_id: params.client_reference_id ?? clickId,
    metadata,
    ...(params.mode === "subscription"
      ? {
          subscription_data: {
            ...params.subscription_data,
            metadata: { ...params.subscription_data?.metadata, [CLICK_METADATA_KEY]: clickId },
          },
        }
      : {}),
  };
}
