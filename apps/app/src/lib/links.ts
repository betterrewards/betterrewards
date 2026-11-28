// Client-safe helpers for referral links: legacy query parameters and custom short links.
//
// New links always use `?via=<code>`. An instance may additionally accept legacy parameters
// (append-only, for links shared before betterrewards) and may give partners a custom short
// link such as https://acme.com/r/alice. That short link is a redirect rule on the owner's own
// site (Cloudflare, Vercel, Netlify, nginx…) to ?via=<code>; this instance never serves it.

export const REFERRAL_PARAM = "via";
export const MAX_LEGACY_PARAMS = 5;
export const CODE_PLACEHOLDER = "{code}";

const PARAM_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const RESERVED = new Set(["via", "betterrewards_referral", "br_ch"]);

export type LegacyParamError = "format" | "reserved" | "duplicate" | "too_many";

export function legacyParamError(
  name: string,
  existing: readonly string[],
): LegacyParamError | null {
  if (!PARAM_NAME.test(name)) return "format";
  if (RESERVED.has(name) || name.startsWith("utm_")) return "reserved";
  if (existing.includes(name)) return "duplicate";
  if (existing.length >= MAX_LEGACY_PARAMS) return "too_many";
  return null;
}

export const MAX_OUTBOUND_DOMAINS = 10;

/**
 * The install snippet, with data-params when the instance accepts legacy parameters and
 * data-outbound when links to the owner's other domains should carry the click id.
 */
export function snippetTag(
  appUrl: string,
  options: { legacyParams: readonly string[]; outboundDomains: readonly string[] },
): string {
  const params =
    options.legacyParams.length > 0 ? ` data-params="${options.legacyParams.join(",")}"` : "";
  const outbound =
    options.outboundDomains.length > 0
      ? ` data-outbound="${options.outboundDomains.join(",")}"`
      : "";
  return `<script async src="${appUrl}/v1/br.js"${params}${outbound}></script>`;
}

export type ShortLinkTemplate = {
  /** e.g. https://acme.com */
  origin: string;
  /** e.g. acme.com */
  host: string;
  /** Path before the code, e.g. /r/ */
  prefix: string;
};

/**
 * A custom short link template: https://<host>/<prefix>{code}. The code must come last and
 * after a fixed path segment, so one redirect rule can match it.
 */
export function parseShortLinkTemplate(value: string): ShortLinkTemplate | null {
  const trimmed = value.trim();
  if (!trimmed.endsWith(CODE_PLACEHOLDER) || trimmed.split(CODE_PLACEHOLDER).length !== 2) {
    return null;
  }
  try {
    const url = new URL(trimmed.slice(0, -CODE_PLACEHOLDER.length));
    if (url.protocol !== "https:" || url.search || url.hash || url.username || url.password) {
      return null;
    }
    const prefix = url.pathname;
    if (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\/$/.test(prefix)) return null;
    return { origin: url.origin, host: url.host, prefix };
  } catch {
    return null;
  }
}

export function shortLinkFor(template: string, code: string): string | null {
  const parsed = parseShortLinkTemplate(template);
  return parsed ? `${parsed.origin}${parsed.prefix}${encodeURIComponent(code)}` : null;
}

/** The partner-facing short link: the owner's custom template first, then TRACKING_DOMAIN. */
export function partnerShortLink(
  options: { template: string | null; trackingDomain: string | null | undefined },
  code: string,
): string | null {
  if (options.template) return shortLinkFor(options.template, code);
  return options.trackingDomain ? `https://${options.trackingDomain}/${code}` : null;
}

/** Ready-to-paste redirect rules for the template, per hosting platform. */
export function redirectRules(template: ShortLinkTemplate) {
  const { origin, host, prefix } = template;
  const segment = prefix.slice(1, -1);
  const nginxPrefix = prefix.replaceAll("/", "\\/");
  return {
    cloudflare: {
      requestUrl: `${origin}${prefix}*`,
      targetUrl: `${origin}/?${REFERRAL_PARAM}=\${1}`,
      host,
    },
    vercel: JSON.stringify(
      {
        redirects: [
          {
            source: `${prefix}:code`,
            destination: `/?${REFERRAL_PARAM}=:code`,
            permanent: false,
          },
        ],
      },
      null,
      2,
    ),
    netlify: `${prefix}:code  /?${REFERRAL_PARAM}=:code  302`,
    nginx: `location ~ ^${nginxPrefix}([A-Za-z0-9_-]+)$ {\n  return 302 /?${REFERRAL_PARAM}=$1;\n}`,
    segment,
  };
}
