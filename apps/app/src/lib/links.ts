// Client-safe helpers for referral links: legacy query parameters and custom short links.
//
// New links always use `?via=<code>`. An instance may additionally accept legacy parameters
// (append-only, for links shared before betterrewards) and may give partners a custom short
// link such as https://acme.com/r/alice. That short link is a redirect rule on the owner's own
// site (Cloudflare, Vercel, Netlify, nginx…) to ?via=<code>; this instance never serves it.

/** An address as people type it (`youtube.com/@ada`), with https:// put in front when it has no scheme. */
export function withHttps(raw: string): string {
  const value = raw.trim();
  return value === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
}

/** A name as the end of an address: "Café Pro" becomes "cafe-pro". */
export function slugify(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "program"
  );
}

/** Where partners join a program: what the owner typed, or what its name turns into. */
export function joinPageUrl(appUrl: string, slug: string, name: string): string {
  return `${appUrl}/join/${slug.trim().toLowerCase() || slugify(name)}`;
}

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

/**
 * A short-link domain as the owner types it (`https://Go.Acme.com/`), as a bare hostname; null
 * when it is not a public domain name.
 */
export function normalizeTrackingDomain(raw: string): string | null {
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "")
    .replace(/\.$/, "");
  const label = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
  return host.length <= 253 &&
    new RegExp(`^(${label}\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$`).test(host)
    ? host
    : null;
}

/**
 * The partner-facing short link: the verified short-link domain first (supports both web and
 * mobile app links on the owner's own domain), then the custom redirect template.
 */
export function partnerShortLink(
  options: { template: string | null; trackingDomain: string | null | undefined },
  code: string,
): string | null {
  if (options.trackingDomain) return `https://${options.trackingDomain}/${code}`;
  return options.template ? shortLinkFor(options.template, code) : null;
}

/**
 * Whether `hostname` is the site's own host or a subdomain of it, with a leading `www.`
 * on the configured site ignored (`www.acme.com` configured, links on `acme.com` and
 * `app.acme.com` count; `evil-acme.com` and `acme.com.evil.com` never do). Shared by the
 * install check and by program-material links, which must stay on the owner's site for
 * the click to be recorded.
 */
export function isHostnameOnSite(hostname: string, siteHostname: string): boolean {
  const host = hostname.toLowerCase();
  const site = siteHostname.toLowerCase().replace(/^www\./, "");
  if (!host || !site) return false;
  return host === site || host.endsWith(`.${site}`);
}

/**
 * Formats a shareable URL without the redundant `/` on bare root URLs with a query or hash
 * (`https://acme.com?via=alice` instead of `https://acme.com/?via=alice`). Explicit paths like
 * `/pricing?via=alice` stay untouched.
 */
export function formatCleanUrl(url: URL): string {
  if (url.pathname === "/" && (url.search || url.hash)) {
    return `${url.origin}${url.search}${url.hash}`;
  }
  return url.toString();
}

/** Sets `via=<code>` on a copy of `target` (the one place a partner link is stamped). */
function withVia(target: URL, code: string): string {
  const copy = new URL(target.toString());
  copy.searchParams.set(REFERRAL_PARAM, code);
  return formatCleanUrl(copy);
}

/** Builds a partner's `?via=<code>` referral link for a program destination URL. */
export function partnerViaLink(destinationUrl: string, code: string): string {
  return withVia(new URL(destinationUrl), code);
}

/** Builds a link to any page of the product, optionally tagged with the partner's channel. */
export function buildPartnerLink(
  base: string,
  page: string,
  channel: string,
): { url: string } | { error: "page" | "channel" } {
  const baseUrl = new URL(base);
  let target: URL;
  try {
    target = new URL(page.trim() || baseUrl.pathname + baseUrl.search, baseUrl);
  } catch {
    return { error: "page" };
  }
  if (target.origin !== baseUrl.origin) return { error: "page" };
  const url = new URL(withVia(target, baseUrl.searchParams.get(REFERRAL_PARAM) ?? ""));
  const tag = channel.trim().toLowerCase();
  if (tag) {
    if (!/^[a-z0-9_-]{1,40}$/.test(tag)) return { error: "channel" };
    url.searchParams.set("br_ch", tag);
  }
  return { url: formatCleanUrl(url) };
}

/**
 * The link a partner shares. Their short link while it can do what they ask: it always leads to
 * the program's landing page, and only one on the short-link domain (`go.acme.com/<code>`)
 * records a channel itself. A custom one (`acme.com/r/<code>`) is a redirect rule on the owner's
 * site, which may drop it. Otherwise their `?via=` link; `short` says which one it is.
 */
export function partnerShareLink(
  links: { via: string; short: string | null },
  page: string,
  channel: string,
): { url: string; short: boolean } | { error: "page" | "channel" } {
  const full = buildPartnerLink(links.via, page, channel);
  if ("error" in full) return full;
  if (links.short && !page.trim()) {
    const url = new URL(links.short);
    const tag = channel.trim().toLowerCase();
    if (!tag) return { url: links.short, short: true };
    if (url.pathname.split("/").filter(Boolean).length === 1) {
      url.searchParams.set("br_ch", tag);
      return { url: url.toString(), short: true };
    }
  }
  return { ...full, short: false };
}

/**
 * A stored material link (a page on the owner's site, saved without `via`) as one
 * partner gets it: the same page with their `?via=` added, keeping any query and #hash.
 * Null when the stored value is not a usable absolute URL.
 */
export function buildPartnerMaterialLink(storedUrl: string, code: string): string | null {
  try {
    const target = new URL(storedUrl);
    if (target.username || target.password) return null;
    return withVia(target, code);
  } catch {
    return null;
  }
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
