/** First-party cookie holding the click id on the SaaS site's registrable domain. */
export const CLICK_COOKIE = "br_click";
/** Stripe metadata key, on the customer and on Checkout Sessions. */
export const CLICK_METADATA_KEY = "br_click_id";
/** `?via=<code>` on the SaaS site; `?br_click=<id>` is appended by short-link redirects. */
export const VIA_PARAM = "via";
export const CLICK_PARAM = "br_click";

const CLICK_ID = /^clk_[0-9a-f]{32}$/;

export function isClickId(value: unknown): value is string {
  return typeof value === "string" && CLICK_ID.test(value);
}
