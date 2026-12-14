import { describe, expect, it } from "vitest";
import { isPlatformAddress, requestAppUrl, shouldRemember } from "~/server/cloudflare";

const WORKERS = "https://betterrewards.acme.workers.dev";
const CUSTOM = "https://rewards.podwise.example.com";

describe("the app's address on Cloudflare without APP_URL", () => {
  it("tells workers.dev from a custom domain", () => {
    expect(isPlatformAddress(WORKERS)).toBe(true);
    expect(isPlatformAddress(CUSTOM)).toBe(false);
  });

  it("remembers the first address, then prefers a custom domain over workers.dev", () => {
    expect(shouldRemember(WORKERS, null)).toBe(true);
    expect(shouldRemember(CUSTOM, WORKERS)).toBe(true);
    expect(shouldRemember(WORKERS, CUSTOM)).toBe(false);
    expect(shouldRemember(CUSTOM, CUSTOM)).toBe(false);
    // A new custom domain replaces the old one.
    expect(shouldRemember("https://partners.podwise.example.com", CUSTOM)).toBe(true);
  });

  it("runs requests at their own address, and short links with the app's", () => {
    expect(requestAppUrl(`${CUSTOM}/login`, "go.podwise.example.com", CUSTOM)).toBe(CUSTOM);
    expect(requestAppUrl(`${WORKERS}/admin`, "go.podwise.example.com", CUSTOM)).toBe(WORKERS);
    expect(
      requestAppUrl("https://go.podwise.example.com/ada", "go.podwise.example.com", CUSTOM),
    ).toBe(CUSTOM);
    // Before the app was opened anywhere, the short-link domain has nothing better.
    expect(
      requestAppUrl("https://go.podwise.example.com/ada", "go.podwise.example.com", null),
    ).toBe("https://go.podwise.example.com");
  });
});
