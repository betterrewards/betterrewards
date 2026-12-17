import { CLICK_METADATA_KEY, parseClickId } from "@betterrewards/core";
export { readClickId } from "@betterrewards/stripe";

export * from "./webhook";

/** Paddle Billing helpers: webhook verification, payload types, keys and referral checkout fields. */
export const PADDLE_PROVIDER = "paddle" as const;

/**
 * `custom_data` to attach to a Paddle transaction or pass as `customData` to Paddle.js
 * Checkout. Paddle copies it to the subscription and to renewals and one-off charges, so once
 * the customer is attributed renewals credit the same partner without the cookie.
 */
export function referralMetadata(clickId: string | null | undefined): Record<string, string> {
  const valid = parseClickId(clickId);
  return valid ? { [CLICK_METADATA_KEY]: valid } : {};
}

type CheckoutParams = {
  custom_data?: Record<string, unknown>;
} & Record<string, unknown>;

/** Adds the click id to a Paddle transaction's `custom_data` (for Paddle.js pass `customData`). */
export function withReferral<T extends CheckoutParams>(
  params: T,
  clickId: string | null | undefined,
): T {
  const valid = parseClickId(clickId);
  if (!valid) return params;
  return {
    ...params,
    custom_data: { ...params.custom_data, [CLICK_METADATA_KEY]: valid },
  };
}
