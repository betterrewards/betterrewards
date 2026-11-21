import type { ProgramTerms } from "./rules/types";

/** Defaults for a new program. Carried over from the predecessor's platform defaults. */
export const DEFAULT_PROGRAM_TERMS: ProgramTerms = {
  rate: { type: "percent", bps: 3000 },
  duration: { kind: "first_payment" },
  holdDays: 30,
  attributionWindowDays: 30,
  eligibleStripeProductIds: [],
};

/** Snippet cookie lifetime. Safari caps script-set cookies at 7 days anyway. */
export const DEFAULT_CLICK_COOKIE_DAYS = 7;

/** The `?via=<code>` query parameter on the SaaS site. */
export const VIA_QUERY_PARAM = "via";

/** Stripe metadata key the SDK writes the click id under (customer and Checkout Session). */
export const CLICK_METADATA_KEY = "br_click_id";
