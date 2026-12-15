import { describe, expect, it } from "vitest";
import {
  isPlatformAddress,
  requestAppUrl,
  shouldRemember,
  skipsDatabaseSetup,
} from "~/server/cloudflare";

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

  it("skips database setup for health probes, static icons, and scanner 404s on the app host", () => {
    expect(skipsDatabaseSetup("/api/health", false)).toBe(true);
    expect(skipsDatabaseSetup("/robots.txt", false)).toBe(true);
    expect(skipsDatabaseSetup("/favicon.ico", false)).toBe(true);
    expect(skipsDatabaseSetup("/wp-login.php", false)).toBe(true);
    expect(skipsDatabaseSetup("/.env", false)).toBe(true);
    expect(skipsDatabaseSetup("/login", false)).toBe(false);
    expect(skipsDatabaseSetup("/api/webhooks/billing/stripe", false)).toBe(false);
    // Tracking hosts serve arbitrary referral codes and still check health/robots without DB.
    expect(skipsDatabaseSetup("/ada", true)).toBe(false);
    expect(skipsDatabaseSetup("/api/health", true)).toBe(true);
  });
});
