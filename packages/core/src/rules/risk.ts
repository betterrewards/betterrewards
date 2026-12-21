// Risk hints: pure rules over data the instance already has. A hint is evidence
// for a person to look at, never a verdict: nothing here blocks, suspends or moves money.

/** Click-id parameters an advertising platform appends. `fbclid` is deliberately absent: ordinary
 * Facebook posts carry it too. */
export const PAID_SEARCH_AD_PARAMETERS = ["gclid", "gbraid", "wbraid", "msclkid"] as const;
export type PaidSearchAdParameter = (typeof PAID_SEARCH_AD_PARAMETERS)[number];

/** `utm_medium` values that mean paid search. Compared case-insensitively, whole value only. */
export const PAID_SEARCH_UTM_MEDIUMS = ["cpc", "ppc", "paid_search"] as const;

/** Paid-search clicks in one UTC month that raise a hint. */
export const PAID_SEARCH_MIN_CLICKS_IN_MONTH = 5;
/** Blocked self-referrals in one UTC month that raise a hint. */
export const SELF_REFERRAL_MIN_IN_MONTH = 1;

/**
 * Postgres (ARE) patterns for the sweep's SQL count, one per recognised parameter plus the combined
 * prefilter. They must agree with {@link paidSearchParameters} on the same landing URLs; an
 * integration test checks both against one list of examples. A value is one or more characters
 * that are not `&`, `#` or whitespace, so `?gclid=` and `?gclid` never match,
 * and nothing after a `#` counts. Matched without case (`~*`).
 */
export const PAID_SEARCH_SQL_PATTERNS = {
  gclid: "^[^#]*[?&]gclid=[^&#[:space:]]+",
  gbraid: "^[^#]*[?&]gbraid=[^&#[:space:]]+",
  wbraid: "^[^#]*[?&]wbraid=[^&#[:space:]]+",
  msclkid: "^[^#]*[?&]msclkid=[^&#[:space:]]+",
  utm_medium: "^[^#]*[?&]utm_medium=(?:cpc|ppc|paid_search)(?:[&#]|$)",
} as const;

export const PAID_SEARCH_SQL_PATTERN =
  "^[^#]*[?&](?:(?:gclid|gbraid|wbraid|msclkid)=[^&#[:space:]]+|utm_medium=(?:cpc|ppc|paid_search)(?:[&#]|$))";

function queryParamsOf(landingUrl: string): URLSearchParams {
  try {
    return new URL(landingUrl).searchParams;
  } catch {
    // Not an absolute URL: read the query part by hand (a fragment is not a query).
    const queryStart = landingUrl.indexOf("?");
    if (queryStart < 0) return new URLSearchParams();
    const fragmentStart = landingUrl.indexOf("#", queryStart);
    const query =
      fragmentStart >= 0
        ? landingUrl.slice(queryStart + 1, fragmentStart)
        : landingUrl.slice(queryStart + 1);
    return new URLSearchParams(query);
  }
}

/**
 * The recognised advertising parameters present in a landing URL, in canonical order:
 * a click-id parameter needs a non-empty value, `utm_medium` needs a paid-search value.
 */
export function paidSearchParameters(landingUrl: string | null | undefined): string[] {
  if (!landingUrl) return [];
  const found = new Set<string>();
  for (const [rawName, value] of queryParamsOf(landingUrl)) {
    const name = rawName.toLowerCase();
    const paid =
      name === "utm_medium"
        ? (PAID_SEARCH_UTM_MEDIUMS as readonly string[]).includes(value.toLowerCase())
        : (PAID_SEARCH_AD_PARAMETERS as readonly string[]).includes(name) && value.trim() !== "";
    if (paid) found.add(name);
  }
  return [...PAID_SEARCH_AD_PARAMETERS, "utm_medium"].filter((name) => found.has(name));
}

export function isPaidSearchLandingUrl(landingUrl: string | null | undefined): boolean {
  return paidSearchParameters(landingUrl).length > 0;
}

/**
 * The recognised advertising parameters in a request's query (first value each, verbatim), for
 * copying onto the recorded landing page of a short-link click. Everything else is left behind.
 */
export function adParametersToCopy(source: URLSearchParams | string): [string, string][] {
  const params = typeof source === "string" ? new URLSearchParams(source) : source;
  const copied: [string, string][] = [];
  for (const name of PAID_SEARCH_AD_PARAMETERS) {
    const value = params.get(name);
    if (value) copied.push([name, value]);
  }
  const medium = params.get("utm_medium");
  if (
    medium &&
    (PAID_SEARCH_UTM_MEDIUMS as readonly string[]).includes(medium.trim().toLowerCase())
  ) {
    copied.push(["utm_medium", medium]);
  }
  return copied;
}

/**
 * The destination URL with the recognised advertising parameters from the request added (replacing
 * any the destination already carries). This is only what gets recorded; the redirect itself is
 * unchanged, so it is built separately from the recorded URL.
 */
export function landingUrlWithAdParameters(
  destinationUrl: string,
  source: URLSearchParams | string,
): string {
  const copied = adParametersToCopy(source);
  if (copied.length === 0) return destinationUrl;
  try {
    const url = new URL(destinationUrl);
    for (const [name, value] of copied) url.searchParams.set(name, value);
    return url.toString();
  } catch {
    return destinationUrl;
  }
}

/** A landing page with its query string and fragment removed, for hint evidence. */
export function landingPageWithoutQuery(landingUrl: string): string {
  try {
    const url = new URL(landingUrl);
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    const cut = landingUrl.search(/[?#]/);
    return cut >= 0 ? landingUrl.slice(0, cut) : landingUrl;
  }
}

// ---------------------------------------------------------------------------------------------
// Payout details comparison. Two accounts (users) sharing a payout destination is a hint; the
// same account in two programs is one person, not a match. Keys are built in memory only and
// never stored: equality is all the sweep needs, and a stored fingerprint would outlive the
// details it came from.

export type PayoutComparisonMethod = "paypal" | "wise" | "bank_transfer" | "alipay";

/** The structured payout shapes (see the app's payee-structured schemas), read defensively. */
export type PayoutComparisonStructured = {
  kind: "bank_transfer" | "alipay";
  iban?: string;
  accountNumber?: string;
  routingNumber?: string;
  sortCode?: string;
  bsbCode?: string;
  bic?: string;
  institutionNumber?: string;
  transitNumber?: string;
  alipayId?: string;
};

export type PayoutComparisonInput = {
  method: string;
  /** Decrypted free text / summary. Only PayPal and Wise compare on it; bank and Alipay free
   * text is never compared because its format cannot be trusted. */
  details?: string | null;
  structured?: PayoutComparisonStructured | null;
};

export type PayoutComparisonKey = { method: PayoutComparisonMethod; key: string };

const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Below this an address cannot identify anyone (a nickname, a truncated value). */
const MIN_EMAIL_LENGTH = 6;

function emailKey(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized.length >= MIN_EMAIL_LENGTH && EMAIL_LIKE.test(normalized) ? normalized : null;
}

const digitsOnly = (value: string) => value.replace(/[\s-]+/g, "");

/**
 * A comparison key for one account's payout details, or null when there is nothing safe to
 * compare: `other` and free-text bank/Alipay details are skipped, as are values too short to
 * mean anything. A method never matches another method, because the method is part of the key.
 */
export function payoutComparisonKey(input: PayoutComparisonInput): PayoutComparisonKey | null {
  switch (input.method) {
    case "paypal": {
      const details = input.details?.trim() ?? "";
      const email = emailKey(details);
      if (email) return { method: "paypal", key: `paypal:email:${email}` };
      const payerId = details.replace(/[\s-]+/g, "").toUpperCase();
      return /^[A-Z0-9]{13}$/.test(payerId)
        ? { method: "paypal", key: `paypal:payer:${payerId}` }
        : null;
    }
    case "wise": {
      const email = emailKey(input.details);
      return email ? { method: "wise", key: `wise:email:${email}` } : null;
    }
    case "bank_transfer": {
      const structured = input.structured;
      if (!structured || structured.kind !== "bank_transfer") return null;
      const iban = structured.iban?.replace(/[\s-]+/g, "").toUpperCase() ?? "";
      if (iban) {
        return /^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban) && iban.length >= 15
          ? { method: "bank_transfer", key: `bank:iban:${iban}` }
          : null;
      }
      // Account numbers are digits, except SWIFT account numbers which may be alphanumeric.
      const account = structured.accountNumber?.replace(/[\s-]+/g, "").toUpperCase() ?? "";
      if (account.length < 4 || !/^[A-Z0-9]+$/.test(account)) return null;
      const routing = structured.routingNumber ? digitsOnly(structured.routingNumber) : "";
      const sortCode = structured.sortCode ? digitsOnly(structured.sortCode) : "";
      const bsb = structured.bsbCode ? digitsOnly(structured.bsbCode) : "";
      // The 11-character form with branch `XXX` is the head office, the same as the 8-character one.
      const bic =
        structured.bic
          ?.replace(/[\s-]+/g, "")
          .toUpperCase()
          .replace(/^(.{8})XXX$/, "$1") ?? "";
      const institution = structured.institutionNumber
        ? digitsOnly(structured.institutionNumber)
        : "";
      const transit = structured.transitNumber ? digitsOnly(structured.transitNumber) : "";
      let bankCode: string | null = null;
      if (routing) bankCode = `routing:${routing}`;
      else if (sortCode) bankCode = `sort:${sortCode}`;
      else if (bsb) bankCode = `bsb:${bsb}`;
      else if (institution && transit) bankCode = `cad:${institution}-${transit}`;
      else if (bic) bankCode = `bic:${bic}`;
      // An account number on its own (no bank or routing code) identifies nothing.
      return bankCode ? { method: "bank_transfer", key: `bank:${bankCode}:${account}` } : null;
    }
    case "alipay": {
      const structured = input.structured;
      if (!structured || structured.kind !== "alipay") return null;
      const id = structured.alipayId?.trim() ?? "";
      const email = emailKey(id);
      if (email) return { method: "alipay", key: `alipay:email:${email}` };
      const phone = id.replace(/[\s-]+/g, "");
      return /^\+?\d{7,18}$/.test(phone)
        ? { method: "alipay", key: `alipay:phone:${phone}` }
        : null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Disposable email domains: the domain itself and each parent domain count, on label boundaries
// only, so `x.mailinator.com` matches but `notmailinator.com` does not.

const DOMAIN_LIKE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** The domain of an email address (or of a bare domain), lower-cased, or null when unusable. */
export function emailDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  const at = value.lastIndexOf("@");
  const domain = (at >= 0 ? value.slice(at + 1) : value).trim().toLowerCase().replace(/\.+$/, "");
  return DOMAIN_LIKE.test(domain) ? domain : null;
}

/**
 * The blocklisted domain an email address belongs to (itself or a parent domain), or null.
 * Matching on label boundaries only: `mailinator.com.evil.example` does not match
 * `mailinator.com`, and neither does `notmailinator.com`.
 */
export function disposableDomainMatch(
  value: string | null | undefined,
  blocklist: ReadonlySet<string>,
): string | null {
  const domain = emailDomain(value);
  if (!domain) return null;
  const labels = domain.split(".");
  // A match needs at least two labels (a domain, not a public suffix alone).
  for (let i = 0; i + 2 <= labels.length; i++) {
    const suffix = labels.slice(i).join(".");
    if (blocklist.has(suffix)) return suffix;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// UTC month keys (`YYYY-MM`): the paid-search and self-referral hints are per natural month.

function parseMonthKey(key: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match?.[1] || !match[2]) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return month >= 1 && month <= 12 ? { year, month } : null;
}

/** The UTC month a moment falls in, as `YYYY-MM`. */
export function riskMonthKey(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}

/** The first moment of a UTC month key, or null for a malformed key. */
export function riskMonthStart(key: string): Date | null {
  const parsed = parseMonthKey(key);
  return parsed ? new Date(Date.UTC(parsed.year, parsed.month - 1, 1)) : null;
}

/** The month before a UTC month key (`2026-01` → `2025-12`), or null for a malformed key. */
export function previousRiskMonthKey(key: string): string | null {
  const parsed = parseMonthKey(key);
  if (!parsed) return null;
  const date = new Date(Date.UTC(parsed.year, parsed.month - 2, 1));
  return riskMonthKey(date);
}

/**
 * The two months a sweep looks at — the current UTC month and the one before — with the range
 * they cover (`[previousStart, nextStart)`), so one indexed range read serves both.
 */
export function riskMonthWindow(now: Date): {
  previous: string;
  current: string;
  previousStart: Date;
  nextStart: Date;
} {
  const current = riskMonthKey(now);
  const previous = previousRiskMonthKey(current) ?? current;
  const previousStart = riskMonthStart(previous) ?? now;
  const parsed = parseMonthKey(current);
  const nextStart = parsed ? new Date(Date.UTC(parsed.year, parsed.month, 1)) : now;
  return { previous, current, previousStart, nextStart };
}
