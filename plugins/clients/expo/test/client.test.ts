import { afterEach, describe, expect, it, vi } from "vitest";
import withBetterRewards from "../plugin/src/index";
import {
  createBetterRewardsClient,
  createMemoryStorage,
  type LinkingLike,
  type SecureStoreLike,
} from "../src/index";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";

const mockMobileAttributionFetch: typeof fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/api/track/attribution")) {
    return new Response(
      JSON.stringify({
        partner: { name: "Ada" },
        discount: { percentOff: 20, duration: "once", months: null },
        promotionCode: null,
        mobileOffers: { appleOfferId: "partner_20_off", googlePlayOfferId: "partner-20-off" },
      }),
      { status: 200 },
    );
  }
  return new Response(
    JSON.stringify({
      keyId: "HGQ5L79GPT",
      offerId: "partner_20_off",
      productId: "com.acme.pro.monthly",
      appAccountToken: "01234567-89ab-cdef-0123-456789abcdef",
      nonce: "11111111-2222-4333-8444-555555555555",
      timestamp: 1_700_000_000_000,
      signature: "MEUCIQDx...",
    }),
    { status: 200 },
  );
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("@betterrewards/expo client", () => {
  it("captures betterrewards_referral directly from a Universal Link or App Link", async () => {
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
    });

    const id = await client.captureUrl(
      `https://example.com/open?betterrewards_referral=${CLK_1}&br_days=30`,
    );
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

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    const sig = await client.getApplePromotionalOfferSignature({
      productId: "com.hardhackerlabs.murmur.pro.monthly",
    });
    expect(sig?.offerId).toBe("partner_20_off");
    expect(sig?.keyId).toBe("HGQ5L79GPT");
  });

  it("routes Play Install Referrer to /api/track/click, manual applyCode to /api/track/attribution, and respects first_click", async () => {
    const urls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      urls.push(url);
      if (url.endsWith("/api/track/attribution")) {
        return new Response(
          JSON.stringify({
            attributionId: CLK_2,
            clickId: CLK_2,
            expiresInDays: 60,
            attribution: "first_click",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ clickId: CLK_1, cookieDays: 60, attribution: "first_click" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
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
    // Subsequent manual code entry under first_click calls /api/track/attribution and preserves the original click id.
    expect(await client.applyCode("bob")).toBe(CLK_1);
    expect(urls).toEqual([
      "https://rewards.example.com/api/track/click",
      "https://rewards.example.com/api/track/attribution",
    ]);
  });

  it("expires stored click ids once past the attribution window", async () => {
    let currentTime = 1_700_000_000_000;
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => currentTime,
    });

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}&br_days=1`);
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

  it("configures both iOS associatedDomains and Android App Links when domains is provided", () => {
    const result = withBetterRewards(
      { android: { intentFilters: [{ action: "VIEW", data: [{ scheme: "myapp" }] }] } },
      {
        instanceUrl: "https://rewards.example.com",
        domains: ["https://go.example.com", "applinks:app.example.com"],
      },
    );

    expect(result.ios?.associatedDomains).toEqual([
      "applinks:go.example.com",
      "applinks:app.example.com",
    ]);
    expect(result.android?.intentFilters).toEqual([
      { action: "VIEW", data: [{ scheme: "myapp" }] },
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          { scheme: "https", host: "go.example.com" },
          { scheme: "https", host: "app.example.com" },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ]);
  });

  it("accepts expo-secure-store directly as storage without a manual adapter", async () => {
    const store = new Map<string, string>();
    const secureStore: SecureStoreLike = {
      getItemAsync: async (key) => store.get(key) ?? null,
      setItemAsync: async (key, value) => {
        store.set(key, value);
      },
      deleteItemAsync: async (key) => {
        store.delete(key);
      },
    };

    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: secureStore,
      now: () => 1_700_000_000_000,
    });

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(store.size).toBe(1);
    expect(await client.getClickId()).toBe(CLK_1);
  });

  it("auto-detects native ExpoSecureStore when storage is omitted", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("expo", {
      modules: {
        ExpoSecureStore: {
          getValueWithKeyAsync: async (key: string) => store.get(key) ?? null,
          setValueWithKeyAsync: async (value: string, key: string) => {
            store.set(key, value);
          },
          deleteValueWithKeyAsync: async (key: string) => {
            store.delete(key);
          },
        },
      },
    });

    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      now: () => 1_700_000_000_000,
    });

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(store.size).toBe(1);
    expect(await client.getClickId()).toBe(CLK_1);
  });

  it("returns unified purchase attribution for iOS and Android", async () => {
    const iosClient = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        fetch: mockMobileAttributionFetch,
        now: () => 1_700_000_000_000,
      },
      { platform: "ios", getInstallReferrerAsync: async () => null },
    );
    await iosClient.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    const iosAttr = await iosClient.getPurchaseAttribution({ productId: "com.acme.pro.monthly" });
    expect(iosAttr).toMatchObject({
      platform: "ios",
      appAccountToken: "01234567-89ab-cdef-0123-456789abcdef",
      promotionalOffer: { offerId: "partner_20_off" },
    });

    const androidAttr = await iosClient.getPurchaseAttribution({
      platform: "android",
      productId: "com.acme.pro.monthly",
    });
    expect(androidAttr).toMatchObject({
      platform: "android",
      obfuscatedAccountId: CLK_1,
      offerId: "partner-20-off",
    });
  });

  it("auto-captures initial URL, live URL events, and notifies subscribers", async () => {
    const urlListeners: Array<(event: { url: string }) => void> = [];
    const removed = vi.fn<() => void>();
    const linking: LinkingLike = {
      getInitialURL: async () => `https://example.com/?betterrewards_referral=${CLK_1}`,
      addEventListener: (_type, listener) => {
        urlListeners.push(listener);
        return { remove: removed };
      },
    };

    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
    });

    const seen: Array<string | null> = [];
    const unsub = client.subscribe((id) => seen.push(id));
    const stop = client.startAutoCapture({ linking, installReferrer: false });

    await vi.waitFor(() => {
      expect(seen).toEqual([CLK_1]);
    });

    for (const listener of urlListeners) {
      listener({ url: `https://example.com/?betterrewards_referral=${CLK_2}` });
    }
    await vi.waitFor(() => {
      expect(seen).toEqual([CLK_1, CLK_2]);
    });

    stop();
    unsub();
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("reports iOS transactionIds and Android purchaseTokens (with optional inline externalAccountId) to /api/track/conversion", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
      fetch: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        calls.push({ url, body: typeof init?.body === "string" ? init.body : "" });
        return new Response(
          JSON.stringify({ ok: true, outcome: { result: "earned", amount: 199 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);

    expect(await client.reportConversion({ transactionId: "not-numeric" })).toEqual({
      ok: false,
      reason: "invalid_transaction_id",
    });
    expect(await client.reportConversion({ purchaseToken: "   " })).toEqual({
      ok: false,
      reason: "invalid_purchase_token",
    });
    expect(calls).toHaveLength(0);

    const iosRes = await client.reportConversion({
      transactionId: "2000000100000001",
      externalAccountId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    });
    expect(iosRes).toEqual({ ok: true, result: "earned", reason: undefined });

    const androidRes = await client.reportConversion({
      purchaseToken: "gp_tok_abc123",
      productId: "pro_monthly",
      purchaseKind: "subscription",
    });
    expect(androidRes).toEqual({ ok: true, result: "earned", reason: undefined });

    expect(calls).toEqual([
      {
        url: "https://rewards.example.com/api/track/conversion",
        body: JSON.stringify({
          platform: "ios",
          transactionId: "2000000100000001",
          externalAccountId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          attributionId: CLK_1,
        }),
      },
      {
        url: "https://rewards.example.com/api/track/conversion",
        body: JSON.stringify({
          platform: "android",
          purchaseToken: "gp_tok_abc123",
          productId: "pro_monthly",
          purchaseKind: "subscription",
        }),
      },
    ]);
  });
});
