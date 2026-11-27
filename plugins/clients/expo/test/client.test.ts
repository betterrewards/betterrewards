import { describe, expect, it } from "vitest";
import withBetterRewards from "../plugin/src/index";
import { createBetterRewardsClient, createMemoryStorage } from "../src/index";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";

describe("@betterrewards/expo client", () => {
  it("captures br_click directly from a Universal Link or App Link", async () => {
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
    });

    const id = await client.captureUrl(`https://example.com/open?br_click=${CLK_1}&br_days=30`);
    expect(id).toBe(CLK_1);
    expect(await client.getClickId()).toBe(CLK_1);
    expect(await client.getAppleAppAccountToken()).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(await client.getGooglePlayObfuscatedAccountId()).toBe(CLK_1);
  });

  it("requests a StoreKit 2 Promotional Offer signature from the instance", async () => {
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
      fetch: async () =>
        new Response(
          JSON.stringify({
            keyId: "HGQ5L79GPT",
            offerId: "partner_20_off",
            productId: "com.hardhackerlabs.murmur.pro.monthly",
            appAccountToken: "01234567-89ab-cdef-0123-456789abcdef",
            nonce: "11111111-2222-4333-8444-555555555555",
            timestamp: 1_700_000_000_000,
            signature: "MEUCIQDx...",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    await client.captureUrl(`https://example.com/?br_click=${CLK_1}`);
    const sig = await client.getApplePromotionalOfferSignature({
      productId: "com.hardhackerlabs.murmur.pro.monthly",
    });
    expect(sig?.offerId).toBe("partner_20_off");
    expect(sig?.keyId).toBe("HGQ5L79GPT");
  });

  it("captures a referral code from Android Play Install Referrer and respects first_click", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      const clickId = calls === 1 ? CLK_1 : CLK_2;
      return new Response(JSON.stringify({ clickId, cookieDays: 60, attribution: "first_click" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com/",
        storage: createMemoryStorage(),
        fetch: mockFetch,
        now: () => 1_700_000_000_000,
      },
      {
        getInstallReferrerAsync: async () => ({ installReferrer: "via=ada&utm_source=youtube" }),
      },
    );

    expect(await client.captureInstallReferrer()).toBe(CLK_1);
    // Subsequent click under first_click preserves the original click id.
    expect(await client.applyCode("bob")).toBe(CLK_1);
  });

  it("expires stored click ids once past the attribution window", async () => {
    let currentTime = 1_700_000_000_000;
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => currentTime,
    });

    await client.captureUrl(`https://example.com/?br_click=${CLK_1}&br_days=1`);
    expect(await client.getClickId()).toBe(CLK_1);

    currentTime += 2 * 86_400_000;
    expect(await client.getClickId()).toBeNull();
  });

  it("merges associatedDomains in the Expo Config Plugin without duplicates", () => {
    const result = withBetterRewards(
      { ios: { associatedDomains: ["applinks:existing.example.com"] } },
      {
        instanceUrl: "https://rewards.example.com",
        associatedDomains: ["applinks:existing.example.com", "applinks:go.example.com"],
      },
    );

    expect(result.ios?.associatedDomains).toEqual([
      "applinks:existing.example.com",
      "applinks:go.example.com",
    ]);
    expect(result.extra?.betterrewards).toEqual({
      instanceUrl: "https://rewards.example.com",
      androidInstallReferrer: true,
    });
  });
});
