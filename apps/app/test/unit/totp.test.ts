import { describe, expect, it } from "vitest";
import { base32Encode, matchTotp, totpCode, totpStep, totpUri } from "~/server/auth/totp";

const SECRET = Buffer.from("12345678901234567890");

describe("one-time codes", () => {
  it.each([
    // RFC 6238, appendix B (the last six of its eight digits).
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("gives the RFC's code at second %i", (second, code) => {
    expect(totpCode(SECRET, totpStep(new Date(second * 1000)))).toBe(code);
  });

  it("encodes the secret as RFC 4648 base32", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Encode(SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("takes a code one step early or late, once", () => {
    const now = new Date("2026-05-01T10:00:15.000Z");
    const step = totpStep(now);
    for (const drift of [-1, 0, 1]) {
      expect(matchTotp(SECRET, totpCode(SECRET, step + drift), now, null)).toBe(step + drift);
    }
    expect(matchTotp(SECRET, totpCode(SECRET, step - 2), now, null)).toBeNull();
    expect(matchTotp(SECRET, totpCode(SECRET, step + 2), now, null)).toBeNull();
    expect(matchTotp(SECRET, totpCode(SECRET, step), now, step)).toBeNull();
    expect(matchTotp(SECRET, "12345", now, null)).toBeNull();
  });

  it("names the account and the company for the app", () => {
    const uri = new URL(totpUri({ issuer: "Acme & Co", account: "o@example.com", secret: "ABC" }));
    expect(uri.toString()).toContain("otpauth://totp/Acme%20%26%20Co:o%40example.com?");
    expect(uri.searchParams.get("secret")).toBe("ABC");
    expect(uri.search).toContain("issuer=Acme%20%26%20Co");
  });
});
