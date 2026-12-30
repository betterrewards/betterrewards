import { afterEach, describe, expect, it, vi } from "vitest";
import withBetterRewards from "../plugin/src/index";
import {
  ATTRIBUTION_STORAGE_KEY,
  clickIdToAppleAppAccountToken,
  createBetterRewardsClient,
  createDefaultStorage,
  createMemoryStorage,
  getNativeModule,
  INSTALL_REFERRER_STORAGE_KEY,
  resolveStorage,
  type AttributionStorage,
  type LinkingLike,
  type SecureStoreLike,
} from "../src/index";
import { readReactNativePlatform } from "../src/native";

/** A promise the test settles itself (`Promise.withResolvers` needs ES2024). */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";

const mockReferralFetch: typeof fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/api/track/attribution")) {
    return new Response(
      JSON.stringify({
        partner: { name: "Ada" },
        discount: { percentOff: 20, duration: "once", months: null },
        promotionCode: null,
        mobileOffers: { appStoreOfferId: "partner_20_off", googlePlayOfferId: "partner-20-off" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(null, { status: 404 });
};

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

  it("supports br_first=1 and last_click overwrite semantics on direct click URLs", async () => {
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
    });

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    // br_first=1 preserves the existing click id.
    expect(
      await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}&br_first=1`),
    ).toBe(CLK_1);
    // Without br_first=1 (last_click), the newer click replaces the old one.
    expect(await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}`)).toBe(
      CLK_2,
    );
  });

  it("supports custom referral params and ignores invalid or overly long codes", async () => {
    const seenCodes: string[] = [];
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      params: ["ref", "partner"],
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
      fetch: async (_input, init) => {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const parsed = JSON.parse(rawBody) as { code?: string };
        if (parsed.code) seenCodes.push(parsed.code);
        return new Response(
          JSON.stringify({ clickId: CLK_1, cookieDays: 30, attribution: "last_click" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    // Overlong code (> 64 chars) is ignored without hitting the network.
    expect(await client.captureUrl(`https://example.com/?ref=${"a".repeat(65)}`)).toBeNull();
    expect(seenCodes).toEqual([]);

    // Custom param captures cleanly and strips trailing delimiters.
    expect(await client.captureUrl("https://example.com/?partner=ada/extra")).toBe(CLK_1);
    expect(seenCodes).toEqual(["ada"]);
  });

  it("routes Play Install Referrer to /api/track/click and an entered code to /api/track/attribution, which replaces even a first_click attribution", async () => {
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
        platform: "android",
        getInstallReferrerAsync: async () => ({ installReferrer: "via=ada&utm_source=youtube" }),
      },
    );

    expect(await client.captureInstallReferrer()).toBe(CLK_1);
    // The user typed this code on purpose, so it wins over the earlier first_click capture.
    expect(await client.applyCode("bob")).toEqual({
      ok: true,
      attributionId: CLK_2,
      referral: null,
      bound: false,
    });
    expect(await client.getClickId()).toBe(CLK_2);
    expect(urls).toEqual([
      "https://rewards.example.com/api/track/click",
      "https://rewards.example.com/api/track/attribution",
    ]);
  });

  it("consumes Android Play Install Referrer at most once per install so relaunches never inflate clicks or overwrite newer links", async () => {
    const storage = createMemoryStorage();
    let nativeReads = 0;
    let clickRequests = 0;
    const mockFetch: typeof fetch = async () => {
      clickRequests += 1;
      return new Response(
        JSON.stringify({ clickId: CLK_1, cookieDays: 90, attribution: "last_click" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const nativeModule = {
      platform: "android" as const,
      getInstallReferrerAsync: async () => {
        nativeReads += 1;
        return { installReferrer: "via=ada" };
      },
    };

    const firstLaunch = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage,
        fetch: mockFetch,
        now: () => 1_700_000_000_000,
      },
      nativeModule,
    );
    expect(await firstLaunch.captureInstallReferrer()).toBe(CLK_1);
    expect(nativeReads).toBe(1);
    expect(clickRequests).toBe(1);
    expect(await storage.getItem(INSTALL_REFERRER_STORAGE_KEY)).toBe("1");

    // User later clicks a different partner's link (last_click overwrites to CLK_2).
    expect(
      await firstLaunch.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}`),
    ).toBe(CLK_2);

    // Next cold launch must NOT re-read Play Install Referrer, must NOT hit /api/track/click, and must preserve CLK_2.
    const secondLaunch = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage,
        fetch: mockFetch,
        now: () => 1_700_000_100_000,
      },
      nativeModule,
    );
    expect(await secondLaunch.captureInstallReferrer()).toBe(CLK_2);
    expect(nativeReads).toBe(1);
    expect(clickRequests).toBe(1);
  });

  it("marks organic Play Install Referrer handled, and retries referred installs if the first network call fails", async () => {
    // 1. Organic install: skipped on subsequent launches.
    const organicStorage = createMemoryStorage();
    let organicReads = 0;
    const organicClient = createBetterRewardsClient(
      { instanceUrl: "https://rewards.example.com", storage: organicStorage },
      {
        platform: "android",
        getInstallReferrerAsync: async () => {
          organicReads += 1;
          return { installReferrer: "utm_source=google-play&utm_medium=organic" };
        },
      },
    );
    expect(await organicClient.captureInstallReferrer()).toBeNull();
    expect(await organicClient.captureInstallReferrer()).toBeNull();
    expect(organicReads).toBe(1);

    // 2. Referred install while offline: retries on next launch and marks handled once captured.
    const retryStorage = createMemoryStorage();
    let attempt = 0;
    const retryClient = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: retryStorage,
        fetch: async () => {
          attempt += 1;
          if (attempt === 1) throw new Error("network offline");
          return new Response(
            JSON.stringify({ clickId: CLK_1, cookieDays: 30, attribution: "last_click" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
      {
        platform: "android",
        getInstallReferrerAsync: async () => ({ installReferrer: "via=ada" }),
      },
    );
    expect(await retryClient.captureInstallReferrer()).toBeNull();
    expect(await retryStorage.getItem(INSTALL_REFERRER_STORAGE_KEY)).toBeNull();

    expect(await retryClient.captureInstallReferrer()).toBe(CLK_1);
    expect(await retryStorage.getItem(INSTALL_REFERRER_STORAGE_KEY)).toBe("1");
    expect(attempt).toBe(2);

    // Subsequent call after success is a no-op.
    expect(await retryClient.captureInstallReferrer()).toBe(CLK_1);
    expect(attempt).toBe(2);
  });

  it("gives up on a Play Install Referrer that never answers, and reads it again next launch", async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      let reads = 0;
      const client = createBetterRewardsClient(
        { instanceUrl: "https://rewards.example.com", storage },
        {
          platform: "android",
          getInstallReferrerAsync: () => {
            reads += 1;
            return new Promise(() => {});
          },
        },
      );
      const capture = client.captureInstallReferrer();
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await capture).toBeNull();
      expect(await storage.getItem(INSTALL_REFERRER_STORAGE_KEY)).toBeNull();

      const nextLaunch = client.captureInstallReferrer();
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await nextLaunch).toBeNull();
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears stored attribution and notifies subscribers", async () => {
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      now: () => 1_700_000_000_000,
    });
    const seen: Array<string | null> = [];
    client.subscribe((id) => seen.push(id));

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    await client.clearAttribution();
    // Clearing again when already empty does not re-emit.
    await client.clearAttribution();

    expect(await client.getClickId()).toBeNull();
    expect(seen).toEqual([CLK_1, null]);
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

  it("handles malformed URLs, corrupted storage, throwing storage, and HTTP/timeout errors gracefully", async () => {
    const storage = createMemoryStorage();
    await storage.setItem(ATTRIBUTION_STORAGE_KEY, "{not-valid-json");

    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage,
      fetch: async () => new Response("server error", { status: 500 }),
    });

    expect(await client.getClickId()).toBeNull();
    expect(await client.captureUrl("not a valid url")).toBeNull();
    expect(await client.applyCode("ada")).toEqual({
      ok: false,
      reason: "server_error",
      attributionId: null,
    });
    expect(await client.reportConversion({ transactionId: "2000000100000001" })).toEqual({
      ok: false,
      reason: "server_error",
    });

    // Throwing storage never crashes host app calls.
    const brokenStorage: AttributionStorage = {
      getItem: async () => {
        throw new Error("keychain locked");
      },
      setItem: async () => {
        throw new Error("keychain locked");
      },
      removeItem: async () => {
        throw new Error("keychain locked");
      },
    };
    const brokenClient = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: brokenStorage,
    });
    expect(
      await brokenClient.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`),
    ).toBe(CLK_1);
    await expect(brokenClient.clearAttribution()).resolves.toBeUndefined();

    // Timeout aborts cleanly and returns null.
    vi.useFakeTimers();
    const slowClient = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      timeoutMs: 50,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    const pending = slowClient.applyCode("ada");
    await vi.advanceTimersByTimeAsync(60);
    expect(await pending).toEqual({ ok: false, reason: "network_error", attributionId: null });
  });

  it("validates clickIdToAppleAppAccountToken and resolves native module safely", async () => {
    expect(clickIdToAppleAppAccountToken(CLK_1)).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(clickIdToAppleAppAccountToken("invalid")).toBeNull();

    expect(await getNativeModule().getInstallReferrerAsync()).toBeNull();

    vi.stubGlobal("expo", {
      modules: {
        BetterRewardsExpo: {
          platform: "ios",
          getInstallReferrerAsync: async () => null,
        },
      },
    });
    expect(getNativeModule().platform).toBe("ios");
  });

  it("takes the platform from React Native when the native module cannot say", () => {
    expect(readReactNativePlatform(() => ({ Platform: { OS: "android" } }))).toBe("android");
    expect(readReactNativePlatform(() => ({ Platform: { OS: "ios" } }))).toBe("ios");
    expect(readReactNativePlatform(() => ({ Platform: { OS: "web" } }))).toBeUndefined();
    expect(readReactNativePlatform(() => null)).toBeUndefined();
    expect(
      readReactNativePlatform(() => {
        throw new Error("Cannot find module 'react-native'");
      }),
    ).toBeUndefined();
  });

  it("warns when a native build has no secure storage, and stays quiet in tests and on the web", async () => {
    const warn = vi.fn<(message: string) => void>();
    const memory = createDefaultStorage({ expo: { modules: {} } }, warn);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("expo-secure-store");
    await memory.setItem("k", "v");
    expect(await memory.getItem("k")).toBe("v");

    createDefaultStorage({}, warn);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warns once, with the cause, when storage cannot write, and still rethrows", async () => {
    const warn = vi.fn<(message: string) => void>();
    const storage = resolveStorage(
      {
        getItem: () => null,
        setItem: () => {
          throw new Error("A required entitlement isn't present.");
        },
        removeItem: async () => {
          throw new Error("keychain locked");
        },
      },
      warn,
    );
    await expect(storage.setItem("k", "v")).rejects.toThrow("entitlement");
    await expect(storage.removeItem("k")).rejects.toThrow("keychain locked");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("A required entitlement isn't present.");
    expect(warn.mock.calls[0]?.[0]).toContain("lost when the app restarts");

    const healthy = resolveStorage(createMemoryStorage(), warn);
    await healthy.setItem("k", "v");
    expect(await healthy.getItem("k")).toBe("v");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("accepts React Native's Linking, whose initial URL can be undefined", async () => {
    const linking: LinkingLike = {
      getInitialURL: async () => undefined,
      addEventListener: () => ({ remove() {} }),
    };
    expect(await linking.getInitialURL()).toBeUndefined();
  });

  it("merges associatedDomains in the Expo Config Plugin without duplicates or bare hosts", () => {
    const result = withBetterRewards(
      { ios: { associatedDomains: ["applinks:existing.example.com"] } },
      {
        instanceUrl: "https://rewards.example.com",
        associatedDomains: [
          "applinks:existing.example.com",
          "go.example.com",
          "webcredentials:auth.example.com",
        ],
      },
    );

    expect(result.ios?.associatedDomains).toEqual([
      "applinks:existing.example.com",
      "applinks:go.example.com",
      "webcredentials:auth.example.com",
    ]);
    // Only applinks hosts are added to Android App Links, not webcredentials.
    expect(result.android?.intentFilters).toEqual([
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          { scheme: "https", host: "existing.example.com" },
          { scheme: "https", host: "go.example.com" },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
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

  it("returns unified purchase attribution for iOS and Android, and null when platform is unknown", async () => {
    const unknownPlatformClient = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
    });
    expect(await unknownPlatformClient.getPurchaseAttribution()).toBeNull();

    const iosClient = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        fetch: mockReferralFetch,
        now: () => 1_700_000_000_000,
      },
      { platform: "ios", getInstallReferrerAsync: async () => null },
    );
    await iosClient.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    const iosAttr = await iosClient.getPurchaseAttribution();
    expect(iosAttr).toMatchObject({
      platform: "ios",
      clickId: CLK_1,
      offerId: "partner_20_off",
    });
    // The store's account fields stay the app's own.
    expect(iosAttr).not.toHaveProperty("appAccountToken");

    const androidAttr = await iosClient.getPurchaseAttribution({
      platform: "android",
      offerId: "override-offer",
    });
    expect(androidAttr).toMatchObject({
      platform: "android",
      clickId: CLK_1,
      offerId: "override-offer",
    });
    expect(androidAttr).not.toHaveProperty("obfuscatedAccountId");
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

  it("auto-captures the link that opened the app before it reads the install referrer", async () => {
    const initialUrl = deferred<string>();
    const releaseInitialUrl = initialUrl.resolve;
    const linking: LinkingLike = {
      getInitialURL: () => initialUrl.promise,
      addEventListener: () => ({ remove: () => {} }),
    };
    const storedWhenReferrerRead: Array<string | null> = [];
    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        now: () => 1_700_000_000_000,
      },
      {
        platform: "android",
        getInstallReferrerAsync: async () => {
          storedWhenReferrerRead.push(await client.getClickId());
          return { installReferrer: `betterrewards_referral=${CLK_2}&br_first=1` };
        },
      },
    );
    const seen: Array<string | null> = [];
    client.subscribe((id) => seen.push(id));
    const stop = client.startAutoCapture({ linking });

    await Promise.resolve();
    expect(storedWhenReferrerRead).toEqual([]);
    releaseInitialUrl(`https://example.com/?betterrewards_referral=${CLK_1}&br_first=1`);
    await vi.waitFor(() => {
      expect(storedWhenReferrerRead).toEqual([CLK_1]);
    });
    // First-click: the link that opened the app is kept.
    expect(seen).toEqual([CLK_1]);
    expect(await client.getClickId()).toBe(CLK_1);
    stop();
  });

  it("reports iOS transactionIds and Android purchaseTokens (with optional inline userId) to /api/track/conversion", async () => {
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
      userId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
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
          userId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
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
  it("sends a purchase report again on the next start, until the instance answers it", async () => {
    const storage = createMemoryStorage();
    const reports: unknown[] = [];
    let status = 0;
    let time = 1_700_000_000_000;
    /** The app started anew: only storage is left. */
    const start = () =>
      createBetterRewardsClient(
        {
          instanceUrl: "https://rewards.example.com",
          storage,
          now: () => time,
          fetch: async (_input, init) => {
            reports.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
            if (status === 0) throw new TypeError("Network request failed");
            return status === 200
              ? respond(200, { ok: true, outcome: { result: "earned" } })
              : respond(status, { error: { code: "google_play_api_error" } });
          },
        },
        { platform: "android", getInstallReferrerAsync: async () => null },
      );
    const purchase = { purchaseToken: "gp_tok_1", productId: "pro", userId: "user-1" };

    let client = start();
    expect(await client.reportConversion({ ...purchase, attributionId: CLK_1 })).toEqual({
      ok: false,
      reason: "network_error",
    });
    // Reported again by the app, now with a newer click: the first one stays.
    status = 502;
    await client.reportConversion({ ...purchase, attributionId: CLK_2 });
    const first = {
      platform: "android",
      purchaseToken: "gp_tok_1",
      productId: "pro",
      userId: "user-1",
      attributionId: CLK_1,
    };
    expect(reports).toEqual([first, first]);

    status = 200;
    client = start();
    client.startAutoCapture({ installReferrer: false });
    await vi.waitFor(() => expect(reports).toHaveLength(3));
    expect(reports.at(-1)).toEqual(first);
    await client.retryPendingReports();
    await start().retryPendingReports();
    expect(reports).toHaveLength(3);

    // An answer that will not change (an unknown purchase) is final, and so is a month.
    status = 404;
    await client.reportConversion({ purchaseToken: "gp_unknown" });
    status = 0;
    await client.reportConversion({ purchaseToken: "gp_old" });
    time += 31 * 86_400_000;
    await start().retryPendingReports();
    expect(reports).toHaveLength(5);
  });

  it("keeps every report when several fail at once", async () => {
    const storage = createMemoryStorage();
    let online = false;
    const sent: string[] = [];
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage,
      fetch: async (_input, init) => {
        if (!online) throw new TypeError("Network request failed");
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
        sent.push(body.transactionId);
        return respond(200, { ok: true });
      },
    });
    await Promise.all(
      ["1", "2", "3"].map((transactionId) => client.reportConversion({ transactionId })),
    );
    online = true;
    await client.retryPendingReports();
    expect(sent).toEqual(["1", "2", "3"]);
    expect(await storage.getItem("betterrewards.reports.v1")).toBeNull();
  });

  it("says a code is bound only when the instance bound it", async () => {
    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        now: () => 1_700_000_000_000,
        fetch: async (input) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.endsWith("/api/track/attribution")) {
            return respond(200, {
              attributionId: CLK_2,
              clickId: CLK_2,
              expiresInDays: 1,
              attribution: "last_click",
              referral: null,
              bound: false,
            });
          }
          return respond(404, { error: { code: "unknown_attribution", message: "x" } });
        },
      },
      { platform: "ios", getInstallReferrerAsync: async () => null },
    );

    expect(
      await client.applyCode("brcheck0123", {
        userId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
    ).toMatchObject({ ok: true, attributionId: CLK_2, bound: false });
  });

  it("binds the app's own user id when a code is entered, so store notifications attribute purchases without a report", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    let attributionStatus = 200;
    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        now: () => 1_700_000_000_000,
        fetch: async (input, init) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
          calls.push({ url, body });
          if (url.endsWith("/api/track/attribution")) {
            if (attributionStatus !== 200) {
              return respond(attributionStatus, { error: { code: "x", message: "x" } });
            }
            return respond(200, {
              attributionId: CLK_2,
              clickId: CLK_2,
              expiresInDays: 30,
              attribution: "last_click",
              referral: {
                partner: { name: "Grace" },
                discount: null,
                promotionCode: null,
              },
            });
          }
          if (url.endsWith("/api/track/conversion")) {
            return respond(404, { error: { code: "transaction_not_found", message: "x" } });
          }
          return respond(200, { ok: true });
        },
      },
      { platform: "ios", getInstallReferrerAsync: async () => null },
    );
    const userId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

    expect(await client.applyCode("  ")).toEqual({
      ok: false,
      reason: "invalid_code",
      attributionId: null,
    });
    expect(await client.applyCode("grace", { userId })).toEqual({
      ok: true,
      attributionId: CLK_2,
      referral: { partner: { name: "Grace" }, discount: null, promotionCode: null },
      bound: true,
    });
    expect(calls.at(-1)).toEqual({
      url: "https://rewards.example.com/api/track/attribution",
      body: { code: "grace", platform: "ios", userId },
    });

    // An unknown or rate-limited code keeps what is stored and says why.
    attributionStatus = 404;
    expect(await client.applyCode("nobody")).toEqual({
      ok: false,
      reason: "unknown_code",
      attributionId: CLK_2,
    });
    attributionStatus = 429;
    expect(await client.applyCode("grace")).toMatchObject({ ok: false, reason: "rate_limited" });

    // The remembered user id goes along with a conversion report, and the instance's error is kept.
    expect(await client.reportConversion({ transactionId: "2000000100000001" })).toEqual({
      ok: false,
      reason: "transaction_not_found",
    });
    expect(calls.at(-1)?.body).toEqual({
      platform: "ios",
      transactionId: "2000000100000001",
      userId,
      attributionId: CLK_2,
    });

    // A later link capture is bound to the same user.
    calls.length = 0;
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(calls).toEqual([
      {
        url: "https://rewards.example.com/api/track/identify",
        body: { attributionId: CLK_1, userId, platform: "ios" },
      },
    ]);

    // Signing out forgets the user: nothing more is bound.
    await client.clearAttribution();
    calls.length = 0;
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}`);
    expect(calls).toEqual([]);
  });

  it("identifies a user who signs in after entering a code, and says why it fails", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    let bindStatus = 200;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ ok: bindStatus === 200 }), {
        status: bindStatus,
        headers: { "content-type": "application/json" },
      });
    };
    const noPlatform = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      fetch: fetchImpl,
    });
    await noPlatform.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(await noPlatform.identify("user-1")).toEqual({
      ok: false,
      reason: "unknown_platform",
    });

    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        fetch: fetchImpl,
        now: () => 1_700_000_000_000,
      },
      { platform: "android", getInstallReferrerAsync: async () => null },
    );
    expect(await client.identify("  ")).toEqual({ ok: false, reason: "invalid_account" });
    // No attribution yet: remembered for the next one.
    expect(await client.identify("user-1")).toEqual({ ok: true, bound: false });
    expect(calls).toHaveLength(0);

    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(await client.identify("user-2")).toEqual({ ok: true, bound: true });
    expect(calls.at(-1)).toEqual({
      url: "https://rewards.example.com/api/track/identify",
      body: { attributionId: CLK_1, userId: "user-2", platform: "android" },
    });

    // Already bound to that user: nothing to send.
    calls.length = 0;
    expect(await client.identify("user-2")).toEqual({ ok: true, bound: true });
    expect(calls).toHaveLength(0);

    bindStatus = 404;
    expect(await client.identify("user-3")).toEqual({
      ok: false,
      reason: "unknown_attribution",
    });
    bindStatus = 503;
    expect(await client.identify("user-4")).toEqual({ ok: false, reason: "server_error" });
    expect(await client.identify(null)).toEqual({ ok: true, bound: false });
  });

  it("retries identifying the user, until the instance has it", async () => {
    const binds: unknown[] = [];
    let online = false;
    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        now: () => 1_700_000_000_000,
        fetch: async (input, init) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.endsWith("/api/track/identify")) {
            binds.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
            if (!online) throw new TypeError("Network request failed");
            return respond(200, { ok: true, attributionId: CLK_1 });
          }
          return respond(404, null);
        },
      },
      { platform: "ios", getInstallReferrerAsync: async () => null },
    );
    await client.identify("user-9");

    // Offline when the link is opened: the click is kept, the binding stays pending.
    expect(await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`)).toBe(
      CLK_1,
    );
    expect(binds).toHaveLength(1);

    online = true;
    await client.retryPendingIdentify();
    expect(binds).toHaveLength(2);
    expect(binds.at(-1)).toEqual({ attributionId: CLK_1, userId: "user-9", platform: "ios" });

    // Bound now: later retries send nothing.
    await client.retryPendingIdentify();
    expect(binds).toHaveLength(2);
  });

  it("sends a sign-up once, only for a referred user, and keeps it through a failed call", async () => {
    const sent: unknown[] = [];
    let online = true;
    const client = createBetterRewardsClient(
      {
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        now: () => 1_700_000_000_000,
        fetch: async (input, init) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.endsWith("/api/track/identify")) {
            sent.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
            if (!online) throw new TypeError("Network request failed");
            return respond(200, { ok: true, attributionId: CLK_1, bound: true });
          }
          return respond(404, null);
        },
      },
      { platform: "android", getInstallReferrerAsync: async () => null },
    );

    // Signed up without a referral: a link opened later binds the user, as a user, not a sign-up.
    expect(await client.identify("organic", { signup: true })).toEqual({ ok: true, bound: false });
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(sent).toEqual([{ attributionId: CLK_1, userId: "organic", platform: "android" }]);

    // Referred, then signed up while offline: the sign-up waits for the next try.
    await client.clearAttribution();
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}`);
    sent.length = 0;
    online = false;
    expect(await client.identify("new-user", { signup: true })).toEqual({
      ok: false,
      reason: "network_error",
    });
    online = true;
    await client.retryPendingIdentify();
    expect(sent).toEqual([
      { attributionId: CLK_2, userId: "new-user", platform: "android", signup: true },
      { attributionId: CLK_2, userId: "new-user", platform: "android", signup: true },
    ]);

    // Sent: signing in again on a later launch sends nothing.
    await client.identify("new-user");
    await client.retryPendingIdentify();
    expect(sent).toHaveLength(2);
  });
});
