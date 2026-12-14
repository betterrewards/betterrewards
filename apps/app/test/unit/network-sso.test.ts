import { describe, expect, it } from "vitest";
import { partnerSsoRedirectUrl } from "~/routes/api/network/sso";

const APP_URL = "https://rewards.example.com";

describe("network partner SSO destinations", () => {
  it.each([
    ["home", "/portal"],
    ["payout-method", "/portal/account?tab=payout"],
    ["links", "/portal/links"],
    ["earnings", "/portal/payouts"],
    ["commissions", "/portal/commissions"],
    ["programs", "/portal/programs"],
  ])("maps %s to its fixed portal route and forwards the program", (target, path) => {
    const url = new URL(partnerSsoRedirectUrl(APP_URL, target, "prg_partner_123"));
    const expected = new URL(path, APP_URL);
    expected.searchParams.set("program", "prg_partner_123");
    expect(url.toString()).toBe(expected.toString());
  });

  it.each([undefined, "", "admin", "__proto__", "/admin", "https://evil.example.com"])(
    "falls back to the portal for invalid target %s",
    (target) => {
      expect(partnerSsoRedirectUrl(APP_URL, target, "prg_partner_123")).toBe(
        "https://rewards.example.com/portal?program=prg_partner_123",
      );
    },
  );
});
