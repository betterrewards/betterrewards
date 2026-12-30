import { describe, expect, it, vi } from "vitest";
import {
  createBetterRewardsClient,
  createMemoryStorage,
  type LinkingLike,
  type Referral,
} from "../src/index";
import { createProviderSession } from "../src/react";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";

const REF_1: Referral = {
  partner: { name: "Ada" },
  discount: { percentOff: 20, duration: "once", months: null },
  promotionCode: null,
};

const REF_2: Referral = {
  partner: { name: "Grace" },
  discount: { percentOff: 30, duration: "repeating", months: 3 },
  promotionCode: null,
};

describe("BetterRewardsProvider session lifecycle", () => {
  it("captures initial URL, syncs RevenueCat once, deduplicates applyCode syncs, and clears RevenueCat on clearAttribution", async () => {
    const referralFetches: string[] = [];
    const rcCalls: Array<Record<string, string | null>> = [];
    const urlListeners: Array<(event: { url: string }) => void> = [];
    const removed = vi.fn<() => void>();

    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      fetch: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (init?.method === "POST" && url.endsWith("/api/track/attribution")) {
          return new Response(
            JSON.stringify({ attributionId: CLK_2, expiresInDays: 30, attribution: "last_click" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        referralFetches.push(url);
        const body = url.includes(CLK_2) ? REF_2 : REF_1;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const linking: LinkingLike = {
      getInitialURL: async () => `https://example.com/?betterrewards_referral=${CLK_1}`,
      addEventListener: (_type, listener) => {
        urlListeners.push(listener);
        return { remove: removed };
      },
    };

    let clickId: string | null = null;
    let referral: Referral | null = null;
    let ready = false;

    const session = createProviderSession(
      {
        client,
        linking,
        revenueCat: {
          setAttributes: (attrs) => {
            rcCalls.push(attrs);
          },
        },
        captureInstallReferrer: false,
      },
      {
        onClickId: (id) => {
          clickId = id;
        },
        onReferral: (ref) => {
          referral = ref;
        },
        onReady: () => {
          ready = true;
        },
      },
    );

    await session.readyPromise;
    expect(ready).toBe(true);
    expect(clickId).toBe(CLK_1);
    expect(referral).toEqual(REF_1);
    expect(rcCalls).toEqual([{ betterrewards_referral: CLK_1 }]);

    const fetchesBeforeApply = referralFetches.length;
    // applyCode emits via subscribe AND awaits sync(id): in-flight dedupe must keep it to 1 fetch & 1 RC call.
    expect(await session.applyCode("grace")).toMatchObject({ ok: true, attributionId: CLK_2 });
    expect(clickId).toBe(CLK_2);
    expect(referral).toEqual(REF_2);
    expect(referralFetches.length - fetchesBeforeApply).toBe(1);
    expect(rcCalls).toEqual([{ betterrewards_referral: CLK_1 }, { betterrewards_referral: CLK_2 }]);

    // Clearing attribution removes local state and clears the RevenueCat attribute once.
    await session.clearAttribution();
    expect(clickId).toBeNull();
    expect(referral).toBeNull();
    expect(rcCalls).toEqual([
      { betterrewards_referral: CLK_1 },
      { betterrewards_referral: CLK_2 },
      { betterrewards_referral: null },
    ]);

    // Live URL event updates state again while active.
    for (const listener of urlListeners) {
      listener({ url: `https://example.com/?betterrewards_referral=${CLK_1}` });
    }
    await vi.waitFor(() => {
      expect(clickId).toBe(CLK_1);
      expect(referral).toEqual(REF_1);
    });

    session.stop();
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("sends a purchase report that failed before, when the app starts", async () => {
    let online = false;
    const paths: string[] = [];
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      fetch: async (input) => {
        if (!online) throw new TypeError("Network request failed");
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        paths.push(new URL(url).pathname);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await client.reportConversion({ purchaseToken: "gp_tok_1" });
    online = true;
    const session = createProviderSession(
      { client, captureInstallReferrer: false },
      { onClickId: () => {}, onReferral: () => {}, onReady: () => {} },
    );
    await session.readyPromise;
    expect(paths).toEqual(["/api/track/conversion"]);
    session.stop();
  });

  it("ignores linking failures during startup and never emits updates after stop()", async () => {
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
    });
    const onReady = vi.fn<() => void>();
    const onClickId = vi.fn<(id: string | null) => void>();

    const session = createProviderSession(
      {
        client,
        linking: {
          getInitialURL: async () => {
            throw new Error("linking unavailable");
          },
          addEventListener: () => () => {},
        },
        captureInstallReferrer: false,
      },
      {
        onClickId,
        onReferral: () => {},
        onReady,
      },
    );

    await session.readyPromise;
    expect(onReady).toHaveBeenCalledTimes(1);

    session.stop();
    const callsBefore = onClickId.mock.calls.length;
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    expect(onClickId).toHaveBeenCalledTimes(callsBefore);
  });

  it("drops stale out-of-order getReferral responses when a newer click arrives first", async () => {
    let resolveFirst: ((value: Response) => void) | undefined;
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      fetch: (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes(CLK_1)) {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify(REF_2), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    let latestReferral: Referral | null = null;
    const session = createProviderSession(
      { client, captureInstallReferrer: false },
      {
        onClickId: () => {},
        onReferral: (ref) => {
          latestReferral = ref;
        },
        onReady: () => {},
      },
    );
    await session.readyPromise;

    // Trigger slow fetch for CLK_1, then immediately replace with fast CLK_2.
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}`);

    await vi.waitFor(() => {
      expect(latestReferral).toEqual(REF_2);
    });

    // Now resolve the stale CLK_1 response — it must NOT overwrite REF_2.
    resolveFirst?.(
      new Response(JSON.stringify(REF_1), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(latestReferral).toEqual(REF_2);

    session.stop();
  });
  it("retries a RevenueCat sync that failed, e.g. before Purchases.configure", async () => {
    const storage = createMemoryStorage();
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage,
      fetch: async () =>
        new Response(JSON.stringify(REF_1), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);

    let configured = false;
    const rcCalls: Array<Record<string, string | null>> = [];
    const session = createProviderSession(
      {
        client,
        revenueCat: {
          setAttributes: (attrs) => {
            if (!configured) throw new Error("There is no singleton instance");
            rcCalls.push(attrs);
          },
        },
        captureInstallReferrer: false,
      },
      { onClickId: () => {}, onReferral: () => {}, onReady: () => {} },
    );
    await session.readyPromise;
    expect(rcCalls).toEqual([]);

    configured = true;
    await session.sync();
    await vi.waitFor(() => {
      expect(rcCalls).toEqual([{ betterrewards_referral: CLK_1 }]);
    });
    // Once it went through, it is not sent again.
    await session.sync();
    await Promise.resolve();
    expect(rcCalls).toHaveLength(1);
    session.stop();
  });

  it("keeps retrying the RevenueCat attribute until Purchases is configured, and stops on unmount", async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const client = createBetterRewardsClient({
        instanceUrl: "https://rewards.example.com",
        storage,
        fetch: async () =>
          new Response(JSON.stringify(REF_1), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      });
      await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);

      let configured = false;
      let attempts = 0;
      const rcCalls: Array<Record<string, string | null>> = [];
      const revenueCat = {
        setAttributes: (attrs: Record<string, string | null>) => {
          attempts += 1;
          if (!configured) throw new Error("There is no singleton instance");
          rcCalls.push(attrs);
        },
      };
      const session = createProviderSession(
        { client, revenueCat, captureInstallReferrer: false },
        { onClickId: () => {}, onReferral: () => {}, onReady: () => {} },
      );
      await session.readyPromise;
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(1);

      // The app configures RevenueCat after mounting the provider: the next retry delivers it.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(attempts).toBe(2);
      configured = true;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(rcCalls).toEqual([{ betterrewards_referral: CLK_1 }]);

      // Delivered: nothing more is scheduled.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(attempts).toBe(3);
      session.stop();

      // A session that never gets RevenueCat configured stops retrying once it unmounts.
      configured = false;
      attempts = 0;
      const second = createProviderSession(
        { client, revenueCat, captureInstallReferrer: false },
        { onClickId: () => {}, onReferral: () => {}, onReady: () => {} },
      );
      await second.readyPromise;
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(1);
      second.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads the referral again when it could not be loaded at the start", async () => {
    vi.useFakeTimers();
    try {
      let online = false;
      let fetches = 0;
      const client = createBetterRewardsClient({
        instanceUrl: "https://rewards.example.com",
        storage: createMemoryStorage(),
        fetch: async () => {
          fetches += 1;
          if (!online) throw new TypeError("Network request failed");
          return Response.json(REF_1);
        },
      });
      await client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_1}`);
      let referral: Referral | null = null;
      const session = createProviderSession(
        { client, captureInstallReferrer: false },
        {
          onClickId: () => {},
          onReferral: (next) => {
            referral = next;
          },
          onReady: () => {},
        },
      );
      await session.readyPromise;
      expect(referral).toBeNull();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(fetches).toBe(2);
      online = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(referral).toEqual(REF_1);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(fetches).toBe(3);
      session.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
