/** First-party cookie holding the click id on the SaaS site's registrable domain. */
export const CLICK_COOKIE = "betterrewards_referral";
/** Stripe metadata key, on the customer and on Checkout Sessions. */
export const CLICK_METADATA_KEY = "betterrewards_referral";
/** `?via=<code>` on the SaaS site; `?betterrewards_referral=<id>` is appended by short-link redirects. */
export const VIA_PARAM = "via";
export const CLICK_PARAM = "betterrewards_referral";
/** Next to betterrewards_referral: how many days the cookie should last (the program's attribution window). */
export const CLICK_DAYS_PARAM = "br_days";
/** Next to betterrewards_referral: the program keeps the first click, so an existing cookie is not replaced. */
export const FIRST_CLICK_PARAM = "br_first";
/** Cookie lifetime when nothing says otherwise; the server still enforces each program's window. */
export const DEFAULT_COOKIE_DAYS = 90;
export const MAX_COOKIE_DAYS = 365;

export type AttributionModel = "last_click" | "first_click";

/** Extra query parameters an instance may accept for old links (`data-params` on the snippet). */
export const MAX_LEGACY_PARAMS = 5;
const PARAM_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** The parameters the snippet reads, in order: always `via`, then the instance's legacy ones. */
export function referralParams(legacy: string | null | undefined): string[] {
  const extra = (legacy ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => PARAM_NAME.test(name) && name !== VIA_PARAM && name !== CLICK_PARAM);
  return [VIA_PARAM, ...new Set(extra)].slice(0, 1 + MAX_LEGACY_PARAMS);
}

/**
 * The referral code in a query string: the first of `params` present. A redirect rule that
 * captures too much (`?via=alice?x=1`) still yields `alice`.
 */
export function readReferralCode(search: string, params: readonly string[]): string | null {
  const query = new URLSearchParams(search);
  for (const name of params) {
    const raw = query.get(name);
    const code = raw?.split(/[?&#/]/)[0]?.trim();
    if (code && code.length <= 64) return code;
  }
  return null;
}

/** Cookie lifetime in days from a server value or URL parameter, clamped to 1..365. */
export function cookieDays(value: unknown): number {
  const days = typeof value === "string" ? Number(value) : value;
  return typeof days === "number" && Number.isFinite(days) && days >= 1
    ? Math.min(Math.round(days), MAX_COOKIE_DAYS)
    : DEFAULT_COOKIE_DAYS;
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** `data-outbound="app.example.io, example.dev"`: the owner's other domains. */
export function parseDomainList(value: string | null | undefined): string[] {
  return [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((item) =>
          item
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, "")
            .replace(/^\.+/, "")
            .replace(/\/.*$/, ""),
        )
        .filter((item) => HOSTNAME.test(item)),
    ),
  ];
}

/** Whether `host` is one of `domains` or a subdomain of one. */
export function matchesDomain(host: string, domains: readonly string[]): boolean {
  const name = host.toLowerCase();
  return domains.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

const CLICK_ID = /^clk_[0-9a-f]{32}$/;

export function isClickId(value: unknown): value is string {
  return typeof value === "string" && CLICK_ID.test(value);
}
