import { CLICK_METADATA_KEY, parseClickId } from "@betterrewards/core";

export * from "./webhook";

export const POLAR_PROVIDER = "polar" as const;

/** First-party cookie holding the click id on the SaaS site's registrable domain. */
export const CLICK_COOKIE = "betterrewards_referral";
export { CLICK_METADATA_KEY };

/** Reads the click id from a Cookie header, as the Stripe helper does. */
export function readClickId(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== CLICK_COOKIE) continue;
    let value: string;
    try {
      value = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
    return parseClickId(value);
  }
  return null;
}

/** Metadata fields to attach to a Polar customer/checkout for a valid click id. */
export function referralMetadata(clickId: string | null | undefined): Record<string, string> {
  const id = parseClickId(clickId);
  return id ? { [CLICK_METADATA_KEY]: id } : {};
}

export type PolarCheckoutParams = {
  metadata?: Record<string, string>;
  customer_metadata?: Record<string, string>;
} & Record<string, unknown>;

/**
 * Adds the click id to a Polar Checkout Session: `metadata` is copied to the order and
 * subscription (so renewals keep it), and `customer_metadata` to the customer created by the
 * checkout. Polar Checkout Links only accept `reference_id` / UTM query parameters, so create
 * a Checkout Session through the API with these fields to attribute a referral.
 */
export function withReferral<T extends PolarCheckoutParams>(
  params: T,
  clickId: string | null | undefined,
): T {
  const id = parseClickId(clickId);
  if (!id) return params;
  return {
    ...params,
    metadata: { ...params.metadata, [CLICK_METADATA_KEY]: id },
    customer_metadata: { ...params.customer_metadata, [CLICK_METADATA_KEY]: id },
  };
}
