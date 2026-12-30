import { describe, expect, it, vi } from "vitest";
import {
  createBetterRewardsClient,
  createMemoryStorage,
  getNativeModule,
  type BetterRewardsNativeModule,
} from "../src/index";
import { createProviderSession } from "../src/react";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";

const aliceLink = async () => "https://go.example.com/alice";

/** An iPhone with `copied` on its pasteboard, and an instance that knows the code "alice". */
function phone(
  copied: string | null,
  options: { linkDomains?: string[]; offline?: boolean; takeCopiedLink?: boolean } = {},
) {
  const sent: unknown[] = [];
  const takeCopiedLinkAsync = vi.fn<() => Promise<string | null>>(async () => copied);
  const native: BetterRewardsNativeModule = {
    platform: "ios",
    getInstallReferrerAsync: async () => null,
    ...(options.takeCopiedLink === false ? {} : { takeCopiedLinkAsync }),
  };
  const client = createBetterRewardsClient(
    {
      instanceUrl: "https://rewards.example.com",
      linkDomains: options.linkDomains ?? ["go.example.com"],
      storage: createMemoryStorage(),
      fetch: async (_input, init) => {
        if (options.offline) throw new Error("offline");
        if (init?.method !== "POST") return Response.json({ partner: { name: "Alice" } });
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          code: string;
        };
        sent.push(body);
        return body.code.toLowerCase() === "alice"
          ? Response.json({
              attributionId: CLK_1,
              expiresInDays: 30,
              bound: "userId" in body,
            })
          : new Response(null, { status: 404 });
      },
    },
    native,
  );
  return { client, sent, takeCopiedLinkAsync };
}

describe("the link an iPhone user copied before installing", () => {
  it("applies the code of a partner's short link and binds the user", async () => {
    const { client, sent } = phone(" https://go.example.com/alice ");
    expect(await client.applyCopiedLink({ userId: "user-1" })).toEqual({
      ok: true,
      code: "alice",
      attributionId: CLK_1,
      referral: null,
      bound: true,
    });
    expect(await client.getClickId()).toBe(CLK_1);
    expect(sent).toEqual([{ code: "alice", platform: "ios", userId: "user-1" }]);
  });

  it("drops anything else on the phone, without a request", async () => {
    for (const copied of [
      null,
      "",
      "ALICE",
      "https://bank.example.com/alice",
      "https://acme.example.com/?via=alice",
      "https://go.example.com/alice/extra",
      "see https://go.example.com/alice",
    ]) {
      const { client, sent } = phone(copied);
      expect(await client.applyCopiedLink()).toBeNull();
      expect(sent).toEqual([]);
    }
  });

  it("does not look when a referral is stored, or when no link domain is configured", async () => {
    const referred = phone("https://go.example.com/alice");
    await referred.client.captureUrl(`https://example.com/?betterrewards_referral=${CLK_2}`);
    expect(await referred.client.applyCopiedLink()).toBeNull();
    expect(await referred.client.getClickId()).toBe(CLK_2);
    expect(referred.takeCopiedLinkAsync).not.toHaveBeenCalled();

    const unconfigured = phone("https://go.example.com/alice", { linkDomains: [] });
    expect(await unconfigured.client.applyCopiedLink()).toBeNull();
    expect(unconfigured.takeCopiedLinkAsync).not.toHaveBeenCalled();
  });

  it("returns the code when applying it failed, for the code field", async () => {
    const offline = phone("https://go.example.com/alice", { offline: true });
    expect(await offline.client.applyCopiedLink()).toMatchObject({
      ok: false,
      reason: "network_error",
      code: "alice",
    });
    const unknown = phone("https://go.example.com/bob");
    expect(await unknown.client.applyCopiedLink()).toMatchObject({
      ok: false,
      reason: "unknown_code",
      code: "bob",
    });
  });

  it("does nothing without the native function (Android, Expo Go, older builds)", async () => {
    const { client } = phone(null, { takeCopiedLink: false });
    expect(await client.applyCopiedLink()).toBeNull();

    const base = { platform: "ios", getInstallReferrerAsync: async () => null };
    vi.stubGlobal("expo", { modules: { BetterRewardsExpo: base } });
    expect(await getNativeModule().takeCopiedLinkAsync?.()).toBeNull();
    vi.stubGlobal("expo", {
      modules: { BetterRewardsExpo: { ...base, takeCopiedLinkAsync: aliceLink } },
    });
    expect(await getNativeModule().takeCopiedLinkAsync?.()).toBe("https://go.example.com/alice");
    vi.unstubAllGlobals();
  });

  it("updates the provider's referral", async () => {
    const { client } = phone("https://go.example.com/alice");
    const onReferral = vi.fn<(referral: unknown) => void>();
    const session = createProviderSession(
      { client, captureInstallReferrer: false },
      { onClickId: () => {}, onReferral, onReady: () => {} },
    );
    await session.readyPromise;
    expect(await session.applyCopiedLink()).toMatchObject({ ok: true, code: "alice" });
    expect(onReferral).toHaveBeenLastCalledWith({ partner: { name: "Alice" } });
    session.stop();
  });
});

describe("a link pasted into the code field", () => {
  it("applies its code", async () => {
    for (const entry of [
      "https://go.example.com/alice",
      "go.example.com/alice",
      "http://go.example.com/alice?br_ch=youtube",
      `https://acme.example.com/${"long-page/".repeat(8)}?via=alice`,
    ]) {
      const { client, sent } = phone(null);
      expect(await client.applyCode(entry)).toMatchObject({ ok: true });
      expect(sent).toEqual([{ code: "alice" }]);
    }
  });

  it("leaves other text for the instance to judge, and refuses long text", async () => {
    const { client, sent } = phone(null);
    expect(await client.applyCode("https://other.example.com/x")).toMatchObject({
      reason: "unknown_code",
    });
    expect(sent).toEqual([{ code: "https://other.example.com/x" }]);
    expect(await client.applyCode(`https://other.example.com/${"x".repeat(64)}`)).toMatchObject({
      reason: "invalid_code",
    });
    expect(sent).toHaveLength(1);
  });
});
