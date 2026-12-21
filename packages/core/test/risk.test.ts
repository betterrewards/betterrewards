import { describe, expect, it } from "vitest";
import {
  adParametersToCopy,
  disposableDomainMatch,
  emailDomain,
  isPaidSearchLandingUrl,
  landingPageWithoutQuery,
  landingUrlWithAdParameters,
  PAID_SEARCH_SQL_PATTERN,
  paidSearchParameters,
  payoutComparisonKey,
  previousRiskMonthKey,
  riskMonthKey,
  riskMonthStart,
  riskMonthWindow,
} from "../src/index";

// The landing URLs both the core rule and the sweep's SQL prefilter are judged on.
const PAID_SEARCH_EXAMPLES: { url: string; paid: boolean }[] = [
  { url: "https://saas.example.com/pricing?gclid=abc123", paid: true },
  { url: "https://saas.example.com/pricing?via=ada&gbraid=xyz", paid: true },
  { url: "https://saas.example.com/pricing?wbraid=xyz&via=ada", paid: true },
  { url: "https://saas.example.com/?msclkid=abc", paid: true },
  { url: "https://saas.example.com/?utm_medium=cpc", paid: true },
  { url: "https://saas.example.com/?utm_medium=PPC", paid: true },
  { url: "https://saas.example.com/?via=ada&utm_medium=paid_search&x=1", paid: true },
  { url: "https://saas.example.com/?gclid=", paid: false },
  { url: "https://saas.example.com/?gclid", paid: false },
  { url: "https://saas.example.com/?fbclid=abc123", paid: false },
  { url: "https://saas.example.com/?utm_medium=email", paid: false },
  { url: "https://saas.example.com/?utm_medium=cpcx", paid: false },
  { url: "https://saas.example.com/?xgclid=abc123", paid: false },
  { url: "https://saas.example.com/pricing", paid: false },
  { url: "https://saas.example.com/pricing#gclid=abc123", paid: false },
  { url: "https://saas.example.com/#/pricing?gclid=abc123", paid: false },
  { url: "https://saas.example.com/?GCLID=abc123", paid: true },
  { url: "https://saas.example.com/?gclid=&gclid=abc123", paid: true },
];

describe("paid search parameters", () => {
  it("recognises click ids and paid utm_medium values, by any case", () => {
    expect(paidSearchParameters("https://saas.example.com/?gclid=abc")).toEqual(["gclid"]);
    expect(paidSearchParameters("https://saas.example.com/?UTM_MEDIUM=cpc")).toEqual([
      "utm_medium",
    ]);
    expect(paidSearchParameters("https://saas.example.com/?utm_medium=CPC")).toEqual([
      "utm_medium",
    ]);
    expect(
      paidSearchParameters("https://saas.example.com/?msclkid=a&gclid=b&utm_medium=ppc"),
    ).toEqual(["gclid", "msclkid", "utm_medium"]);
  });

  it("judges the shared examples the way the SQL prefilter does", () => {
    for (const { url, paid } of PAID_SEARCH_EXAMPLES) {
      expect({ url, paid: isPaidSearchLandingUrl(url) }).toEqual({ url, paid });
    }
    // The SQL pattern is Postgres syntax; its JS twin (POSIX classes aside) agrees on these URLs.
    const jsPattern = new RegExp(PAID_SEARCH_SQL_PATTERN.replace("[:space:]", "\\s"), "i");
    for (const { url, paid } of PAID_SEARCH_EXAMPLES) {
      expect({ url, paid: jsPattern.test(url) }).toEqual({ url, paid });
    }
  });

  it("needs a non-empty value and ignores fbclid", () => {
    expect(paidSearchParameters("https://saas.example.com/?gclid=")).toEqual([]);
    expect(paidSearchParameters("https://saas.example.com/?fbclid=abc")).toEqual([]);
    expect(paidSearchParameters("https://saas.example.com/?utm_medium=email")).toEqual([]);
    expect(paidSearchParameters("https://saas.example.com/?utm_medium=cpcx")).toEqual([]);
    expect(paidSearchParameters(null)).toEqual([]);
    expect(paidSearchParameters("")).toEqual([]);
  });

  it("copies only recognised parameters, with their values, from a request", () => {
    const params = new URLSearchParams("via=ada&gclid=abc&fbclid=no&utm_medium=email&utm_source=x");
    expect(adParametersToCopy(params)).toEqual([["gclid", "abc"]]);
    expect(adParametersToCopy("gbraid=xyz&utm_medium=CPC")).toEqual([
      ["gbraid", "xyz"],
      ["utm_medium", "CPC"],
    ]);
    expect(adParametersToCopy("gclid=&msclkid=abc")).toEqual([["msclkid", "abc"]]);
  });

  it("adds the copied parameters to the recorded landing page and keeps the rest", () => {
    const destination = "https://saas.example.com/pricing?via=ada";
    expect(landingUrlWithAdParameters(destination, new URLSearchParams("gclid=abc&br_ch=yt"))).toBe(
      "https://saas.example.com/pricing?via=ada&gclid=abc",
    );
    // A parameter the destination already carries is replaced by the request's, not duplicated.
    expect(landingUrlWithAdParameters("https://saas.example.com/?gclid=old", "gclid=new")).toBe(
      "https://saas.example.com/?gclid=new",
    );
    expect(landingUrlWithAdParameters(destination, "nothing=recognised")).toBe(destination);
  });

  it("strips the query string (and fragment) from a landing page", () => {
    expect(landingPageWithoutQuery("https://saas.example.com/pricing?gclid=abc#top")).toBe(
      "https://saas.example.com/pricing",
    );
    expect(landingPageWithoutQuery("/pricing?utm_medium=cpc")).toBe("/pricing");
    expect(landingPageWithoutQuery("https://saas.example.com/pricing")).toBe(
      "https://saas.example.com/pricing",
    );
  });
});

const ibanKey = (value: string) =>
  payoutComparisonKey({
    method: "bank_transfer",
    structured: { kind: "bank_transfer", iban: value },
  });
const usdKey = (routingNumber: string, accountNumber: string) =>
  payoutComparisonKey({
    method: "bank_transfer",
    structured: { kind: "bank_transfer", routingNumber, accountNumber },
  });
const alipayKey = (alipayId: string) =>
  payoutComparisonKey({ method: "alipay", structured: { kind: "alipay", alipayId } });

describe("payout comparison keys", () => {
  it("matches PayPal emails ignoring case and spaces, and payer ids ignoring dashes", () => {
    const a = payoutComparisonKey({ method: "paypal", details: " Ada@Example.com " });
    const b = payoutComparisonKey({ method: "paypal", details: "ada@example.com" });
    expect(a).toEqual(b);
    expect(payoutComparisonKey({ method: "paypal", details: "a1b2c3d4e5f6g" })).toEqual(
      payoutComparisonKey({ method: "paypal", details: "A1B2C3D4E5F6G" }),
    );
  });

  it("never matches across methods, even for the same address", () => {
    const paypal = payoutComparisonKey({ method: "paypal", details: "ada@example.com" });
    const wise = payoutComparisonKey({ method: "wise", details: "ada@example.com" });
    expect(paypal?.key).not.toEqual(wise?.key);
    expect(wise).toEqual({ method: "wise", key: "wise:email:ada@example.com" });
  });

  it("skips other methods, free text, and values too short to mean anything", () => {
    expect(payoutComparisonKey({ method: "other", details: "ada@example.com" })).toBeNull();
    expect(payoutComparisonKey({ method: "paypal", details: "a@b.c" })).toBeNull();
    expect(payoutComparisonKey({ method: "wise", details: "not-an-email" })).toBeNull();
    expect(payoutComparisonKey({ method: "paypal", details: null })).toBeNull();
    expect(
      payoutComparisonKey({ method: "bank_transfer", details: "IBAN DE89370400440532013000" }),
    ).toBeNull();
    expect(
      payoutComparisonKey({ method: "alipay", details: "13800138000 · San Zhang" }),
    ).toBeNull();
  });

  it("matches IBANs with different grouping, and account numbers with their routing code", () => {
    expect(ibanKey("DE89 3704 0044 0532 0130 00")).toEqual(ibanKey("de89370400440532013000"));
    expect(usdKey("0210 00021", "1234 5678")).toEqual(usdKey("021000021", "12345678"));
    // The same account number at a different bank is a different account.
    expect(usdKey("021000021", "12345678")).not.toEqual(usdKey("011401533", "12345678"));
    // Without any bank or routing code, an account number alone identifies nothing.
    expect(
      payoutComparisonKey({
        method: "bank_transfer",
        structured: { kind: "bank_transfer", accountNumber: "12345678" },
      }),
    ).toBeNull();
    expect(
      payoutComparisonKey({
        method: "bank_transfer",
        structured: {
          kind: "bank_transfer",
          routingNumber: "021000021",
          accountNumber: "12",
        },
      }),
    ).toBeNull();
  });

  it("matches Alipay ids as emails or phone numbers, normalised", () => {
    expect(alipayKey("Ada@Example.com")).toEqual(alipayKey("ada@example.com"));
    expect(alipayKey("138 0013-8000")).toEqual(alipayKey("13800138000"));
    expect(alipayKey("123")).toBeNull();
    expect(alipayKey("not an id")).toBeNull();
  });
});

describe("disposable email domains", () => {
  // Built by parts so the addresses are not mistaken for real test data.
  const domain = ["mailinator", "com"].join(".");
  const blocklist = new Set([domain, "trash-mail.example.com"]);

  it("matches the domain and its parents, on label boundaries only", () => {
    expect(disposableDomainMatch(`ada@${domain}`, blocklist)).toBe(domain);
    expect(disposableDomainMatch(`ada@x.${domain}`, blocklist)).toBe(domain);
    expect(disposableDomainMatch(`ada@deep.x.${domain}`, blocklist)).toBe(domain);
    expect(disposableDomainMatch(`ada@not${domain}`, blocklist)).toBeNull();
    expect(disposableDomainMatch(`ada@${domain}.evil.example.com`, blocklist)).toBeNull();
    expect(disposableDomainMatch("ada@example.com", blocklist)).toBeNull();
  });

  it("reads the domain of an address, ignoring case and a trailing dot", () => {
    expect(emailDomain(`Ada@X.${domain.toUpperCase()}.`)).toBe(`x.${domain}`);
    expect(emailDomain(domain)).toBe(domain);
    expect(emailDomain("not an address")).toBeNull();
    expect(emailDomain("ada@localhost")).toBeNull();
    expect(emailDomain(null)).toBeNull();
    expect(disposableDomainMatch(`ADA@${domain.toUpperCase()}`, blocklist)).toBe(domain);
  });
});

describe("risk month keys", () => {
  it("keys months in UTC, at the boundary", () => {
    expect(riskMonthKey(new Date("2026-01-01T00:30:00Z"))).toBe("2026-01");
    expect(riskMonthKey(new Date("2025-12-31T23:30:00Z"))).toBe("2025-12");
    expect(previousRiskMonthKey("2026-01")).toBe("2025-12");
    expect(previousRiskMonthKey("2026-13")).toBeNull();
    expect(riskMonthStart("2026-02")?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    expect(riskMonthStart("nope")).toBeNull();
  });

  it("windows the current and previous months for one range read", () => {
    const window = riskMonthWindow(new Date("2026-01-15T08:00:00Z"));
    expect(window.current).toBe("2026-01");
    expect(window.previous).toBe("2025-12");
    expect(window.previousStart.toISOString()).toBe("2025-12-01T00:00:00.000Z");
    expect(window.nextStart.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });
});
