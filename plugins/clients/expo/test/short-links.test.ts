import { describe, expect, it } from "vitest";
import { createBetterRewardsClient, createMemoryStorage, isReferralLink } from "../src/index";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";

type Call = { url: string; body: unknown };

/** An instance that knows the code "alice" and records each click with a new id. */
function instance() {
  const calls: Call[] = [];
  const ids = [CLK_1, CLK_2];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
    calls.push({ url, body });
    if (url.endsWith("/api/track/click")) {
      const code = (body as { code?: string }).code?.toLowerCase();
      if (code !== "alice") return new Response(null, { status: 404 });
      return Response.json({ clickId: ids.shift(), cookieDays: 30, attribution: "last_click" });
    }
    if (url.endsWith("/api/track/identify")) return Response.json({ ok: true });
    return new Response(null, { status: 404 });
  };
  return { calls, fetchImpl };
}

describe("short links that open the app", () => {
  it("records a click for https://<link domain>/<code>, since the instance never saw it", async () => {
    const { calls, fetchImpl } = instance();
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      linkDomains: ["GO.example.com"],
      storage: createMemoryStorage(),
      fetch: fetchImpl,
      platform: "ios",
    });

    const link = "https://go.example.com/Alice?br_ch=youtube";
    expect(await client.captureUrl(link)).toBe(CLK_1);
    expect(await client.getClickId()).toBe(CLK_1);
    expect(calls).toEqual([
      { url: "https://rewards.example.com/api/track/click", body: { code: "Alice", url: link } },
    ]);
  });

  it("binds a remembered user to the click, so store notifications credit the partner", async () => {
    const { calls, fetchImpl } = instance();
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      linkDomains: ["go.example.com"],
      storage: createMemoryStorage(),
      fetch: fetchImpl,
      platform: "android",
    });
    await client.identify("user-42");
    await client.captureUrl("https://go.example.com/alice");
    // One request records the click and binds the user, so no second call can fail alone.
    expect(calls).toEqual([
      {
        url: "https://rewards.example.com/api/track/click",
        body: {
          code: "alice",
          url: "https://go.example.com/alice",
          platform: "android",
          externalAccountId: "user-42",
        },
      },
    ]);
  });

  it("takes the click id the instance already recorded instead of recording another", async () => {
    // The intent: link (Android) and the iOS page's "Open the app" carry the recorded click.
    const { calls, fetchImpl } = instance();
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      linkDomains: ["go.example.com"],
      storage: createMemoryStorage(),
      fetch: fetchImpl,
    });
    expect(
      await client.captureUrl(
        `https://go.example.com/alice?via=alice&betterrewards_referral=${CLK_2}&br_days=30`,
      ),
    ).toBe(CLK_2);
    expect(
      await client.captureUrl(`acme://betterrewards?via=alice&betterrewards_referral=${CLK_1}`),
    ).toBe(CLK_1);
    expect(calls).toEqual([]);
  });

  it("ignores other domains, the bare domain, deeper paths, unknown codes and http", async () => {
    const { calls, fetchImpl } = instance();
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      linkDomains: ["go.example.com"],
      storage: createMemoryStorage(),
      fetch: fetchImpl,
    });
    for (const url of [
      "https://acme.example.com/alice",
      "https://go.example.com/",
      "https://go.example.com/alice/extra",
      "http://go.example.com/alice",
      "https://go.example.com/%E0%A4%A",
      "https://go.example.com/a",
    ]) {
      expect(await client.captureUrl(url)).toBeNull();
    }
    expect(calls).toEqual([]);

    expect(await client.captureUrl("https://go.example.com/bob")).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("does nothing with short links when no link domain is configured", async () => {
    const { calls, fetchImpl } = instance();
    const client = createBetterRewardsClient({
      instanceUrl: "https://rewards.example.com",
      storage: createMemoryStorage(),
      fetch: fetchImpl,
    });
    expect(await client.captureUrl("https://go.example.com/alice")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("isReferralLink", () => {
  it("recognizes the links the SDK captures, so a router can skip them", () => {
    const domains = ["go.example.com"];
    expect(isReferralLink("https://go.example.com/alice", domains)).toBe(true);
    expect(isReferralLink(`acme://betterrewards?betterrewards_referral=${CLK_1}`)).toBe(true);
    expect(isReferralLink("https://acme.example.com/pricing?via=alice")).toBe(true);
    expect(isReferralLink("/pricing?via=alice")).toBe(true);

    expect(isReferralLink("https://go.example.com/alice")).toBe(false);
    expect(isReferralLink("https://go.example.com/", domains)).toBe(false);
    expect(isReferralLink("https://acme.example.com/settings", domains)).toBe(false);
    expect(isReferralLink("/settings")).toBe(false);
    expect(isReferralLink("::not a url::", domains)).toBe(false);
  });

  it("recognizes the extra params a client is configured with", () => {
    expect(isReferralLink("/pricing?ref=alice")).toBe(false);
    expect(isReferralLink("/pricing?ref=alice", [], ["ref"])).toBe(true);
    expect(isReferralLink("/pricing?REF=alice", [], ["REF"])).toBe(false);
    expect(isReferralLink("/pricing?ref=alice", [], [" Ref "])).toBe(true);
  });
});
