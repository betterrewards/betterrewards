import { describe, expect, it } from "vitest";
import { externalPortalUrl } from "~/lib/partner-portal";

describe("externalPortalUrl", () => {
  it("tells the other console which instance, page and program a link was for", () => {
    const portal = {
      url: "https://console.example.com/open?from=mail",
      appUrl: "https://a.example/",
    };
    expect(externalPortalUrl(portal, { pathname: "/portal/payouts", program: "prg_1" })).toBe(
      "https://console.example.com/open?from=mail&instance=https%3A%2F%2Fa.example&page=%2Fportal%2Fpayouts&program=prg_1",
    );
    expect(
      new URL(externalPortalUrl(portal, { pathname: "/portal" })).searchParams.has("program"),
    ).toBe(false);
  });
});
