import { describe, expect, it } from "vitest";
import { readReferralCode, referralParams } from "../src/shared";

describe("referral parameters", () => {
  it("always reads via first, then valid legacy parameters", () => {
    expect(referralParams(undefined)).toEqual(["via"]);
    expect(referralParams("ref, FPR,via,betterrewards_referral,bad name,ref")).toEqual([
      "via",
      "ref",
      "fpr",
    ]);
    expect(referralParams("a,b,c,d,e,f,g")).toHaveLength(6);
  });

  it("takes the first parameter present and ignores what a redirect rule over-captured", () => {
    const params = ["via", "ref"];
    expect(readReferralCode("?ref=alice", params)).toBe("alice");
    expect(readReferralCode("?ref=bob&via=alice", params)).toBe("alice");
    expect(readReferralCode("?via=alice?br_ch=youtube", params)).toBe("alice");
    expect(readReferralCode("?via=alice/extra", params)).toBe("alice");
    expect(readReferralCode("?utm_source=x", params)).toBeNull();
    expect(readReferralCode(`?via=${"a".repeat(65)}`, params)).toBeNull();
  });
});

describe("cookie lifetime and other domains", () => {
  it("uses the server's attribution window, clamped, and 90 days by default", async () => {
    const { cookieDays } = await import("../src/shared");
    expect(cookieDays(90)).toBe(90);
    expect(cookieDays("30")).toBe(30);
    expect(cookieDays(1000)).toBe(365);
    expect(cookieDays(0)).toBe(90);
    expect(cookieDays(undefined)).toBe(90);
    expect(cookieDays("abc")).toBe(90);
  });

  it("parses data-outbound and matches subdomains", async () => {
    const { matchesDomain, parseDomainList } = await import("../src/shared");
    expect(
      parseDomainList(" https://App.Example.io/path, .example.dev,not a domain,example.dev"),
    ).toEqual(["app.example.io", "example.dev"]);
    expect(matchesDomain("app.example.io", ["app.example.io"])).toBe(true);
    expect(matchesDomain("eu.app.example.io", ["app.example.io"])).toBe(true);
    expect(matchesDomain("evilapp.example.io", ["app.example.io"])).toBe(false);
    expect(matchesDomain("example.com", [])).toBe(false);
  });
});
