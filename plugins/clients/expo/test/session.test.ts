import { describe, expect, it, vi } from "vitest";
import {
  ATTRIBUTION_STORAGE_KEY,
  createBetterRewardsClient,
  createMemoryStorage,
  type AttributionStorage,
  type BetterRewardsClient,
  type MobilePlatform,
  type Referral,
} from "../src/index";
import { createProviderSession } from "../src/react";

const CLK_1 = "clk_0123456789abcdef0123456789abcdef";
const CLK_2 = "clk_fedcba9876543210fedcba9876543210";
const NOW = Date.UTC(2026, 11, 31);
const DAY_MS = 86_400_000;

type Sent = { path: string; body: Record<string, unknown> };

async function slow<T>(value: T): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, 1));
  return value;
}

/** A phone whose storage takes a moment, and an instance that records what it is sent. */
function phone(options: { platform?: MobilePlatform; storage?: AttributionStorage } = {}) {
  const sent: Sent[] = [];
  const instance = { online: true, accepts: true };
  const memory = options.storage ?? createMemoryStorage();
  const client = createBetterRewardsClient({
    instanceUrl: "https://rewards.example.com",
    platform: options.platform ?? "android",
    now: () => NOW,
    storage: {
      getItem: async (key) => slow(await memory.getItem(key)),
      setItem: async (key, value) => slow(await memory.setItem(key, value)),
      removeItem: async (key) => slow(await memory.removeItem(key)),
    },
    fetch: async (input, init) => {
      if (!instance.online) throw new TypeError("Network request failed");
      if (init?.method !== "POST") return Response.json({ partner: { name: "Ada" } });
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body: Record<string, unknown> = JSON.parse(
        typeof init.body === "string" ? init.body : "{}",
      );
      sent.push({ path: new URL(url).pathname.split("/").at(-1) ?? "", body });
      return instance.accepts
        ? Response.json({ ok: true, bound: true })
        : Response.json({ error: { code: "transaction_not_found" } }, { status: 404 });
    },
  });
  return { client, sent, instance, storage: memory };
}

const openLink = (client: BetterRewardsClient, clickId = CLK_1, first = false) =>
  client.captureUrl(
    `https://example.com/?betterrewards_referral=${clickId}${first ? "&br_first=1" : ""}`,
  );
const users = (sent: Sent[]) => sent.map(({ body }) => [body.attributionId, body.userId]);

const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** Whether a user with an account made then is sent as a sign-up. */
async function signups(createdAt: string | undefined, referred = true) {
  const { client, sent } = phone();
  if (referred) await openLink(client);
  await client.setUser("ada", { createdAt });
  if (!referred) await openLink(client);
  return sent.map(({ body }) => body.signup ?? false);
}

/** The provider of an app opened by a partner's link. */
const start = (client: BetterRewardsClient) =>
  createProviderSession(
    {
      client,
      linking: {
        getInitialURL: async () => `https://example.com/?betterrewards_referral=${CLK_1}`,
        addEventListener: () => () => {},
      },
      captureInstallReferrer: false,
    },
    { onClickId: () => {}, onReferral: () => {}, onReady: () => {} },
  );

describe("setUser", () => {
  it("binds the user once, across launches and a sign-out", async () => {
    const { client, sent } = phone();
    await openLink(client);
    await client.setUser("ada");
    await client.setUser("ada");
    await client.setUser(null);
    expect(await client.getClickId()).toBe(CLK_1);
    await client.setUser("ada");
    expect(users(sent)).toEqual([[CLK_1, "ada"]]);
  });

  it("drops the referral when a different user signs in, also when told both at once", async () => {
    const { client, sent } = phone();
    await openLink(client);
    await client.setUser("ada");
    const changes: (string | null)[] = [];
    client.subscribe((clickId) => changes.push(clickId));
    await Promise.all([client.setUser(null), client.setUser("bob")]);
    expect(changes).toEqual([null]);
    expect(await client.getClickId()).toBeNull();
    // Bob's own link counts for Bob.
    await openLink(client, CLK_2);
    expect(users(sent)).toEqual([
      [CLK_1, "ada"],
      [CLK_2, "bob"],
    ]);
  });

  it("knows whose referral it is when that user was never bound (offline)", async () => {
    const { client, sent, instance } = phone();
    await openLink(client);
    instance.online = false;
    await client.setUser("ada");
    instance.online = true;
    await client.setUser("bob");
    expect(await client.getClickId()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("gives a referral from before the sign-in to the user who signs in", async () => {
    const { client, sent } = phone();
    await client.setUser(null);
    await openLink(client);
    await client.setUser("ada");
    expect(users(sent)).toEqual([[CLK_1, "ada"]]);
  });

  it("does not hold a first click for the next user of the phone", async () => {
    const { client } = phone();
    await openLink(client, CLK_1, true);
    await client.setUser("ada");
    await openLink(client, CLK_2, true);
    expect(await client.getClickId()).toBe(CLK_1);
    await client.setUser(null);
    await openLink(client, CLK_2, true);
    expect(await client.getClickId()).toBe(CLK_2);
  });

  it("reads what an earlier version stored", async () => {
    const storage = createMemoryStorage();
    await storage.setItem(
      ATTRIBUTION_STORAGE_KEY,
      JSON.stringify({
        clickId: CLK_1,
        expiresAt: NOW + DAY_MS,
        attribution: "last_click",
        boundAccount: "ada",
      }),
    );
    const { client, sent } = phone({ storage });
    await client.setUser("ada");
    expect(await client.getClickId()).toBe(CLK_1);
    expect(sent).toEqual([]);
    await client.setUser("bob");
    expect(await client.getClickId()).toBeNull();
  });

  it("counts a new account as a sign-up, and only with a referral", async () => {
    expect(await signups(minutesAgo(5))).toEqual([true]);
    expect(await signups(minutesAgo(90))).toEqual([false]);
    expect(await signups(undefined)).toEqual([false]);
    expect(await signups("not a date")).toEqual([false]);
    expect(await signups(minutesAgo(5), false)).toEqual([false]);
  });
});

describe("the provider's userId", () => {
  it("binds a new sign-up to the link that opened the app, whichever is known first", async () => {
    const { client, sent } = phone();
    const session = start(client);
    // Known in the first render, before the link was read.
    await session.userChanged("ada", { createdAt: new Date(NOW).toISOString() });
    expect(sent.map(({ body }) => [body.userId, body.signup])).toEqual([["ada", true]]);
    session.stop();
  });

  it("changes nothing while the session loads, and takes a missing id after a user as a sign-out", async () => {
    const { client } = phone();
    const setUser = vi.spyOn(client, "setUser");
    const session = start(client);
    await session.userChanged(undefined);
    expect(setUser).not.toHaveBeenCalled();
    await session.userChanged("ada");
    await session.userChanged(undefined);
    await session.userChanged(undefined);
    expect(setUser.mock.calls.map(([userId]) => userId)).toEqual(["ada", null]);
    session.stop();
  });

  it("applies a code for the signed-in user", async () => {
    const { client, sent } = phone();
    const session = start(client);
    await session.userChanged("ada");
    await session.applyCode("grace");
    expect(sent.at(-1)).toMatchObject({ path: "attribution", body: { userId: "ada" } });
    session.stop();
  });

  it("reports purchases after the user is bound, even when called first", async () => {
    const { client, sent } = phone();
    const session = start(client);
    void session.userChanged("ada");
    await session.reportPurchases([{ productId: "pro", purchaseToken: "tok" }]);
    expect(sent.map(({ path }) => path)).toEqual(["identify", "conversion"]);
    expect(sent.at(-1)?.body).toMatchObject({ userId: "ada", attributionId: CLK_1 });
    session.stop();
  });
});

describe("reportPurchases", () => {
  const purchase = {
    productId: "pro_monthly",
    transactionId: "GPA.1234",
    purchaseToken: "play-token-1",
    transactionDate: NOW - DAY_MS,
    purchaseState: "purchased",
    obfuscatedAccountIdAndroid: "play-id",
  };

  it("sends a Play purchase with the id Play has for it, until the instance accepts it once", async () => {
    const { client, sent, instance } = phone();
    await openLink(client);
    instance.accepts = false;
    expect(await client.reportPurchases([purchase])).toEqual([
      { ok: false, reason: "transaction_not_found" },
    ]);
    instance.accepts = true;
    // The listener may fire twice for one purchase.
    const twice = await Promise.all([
      client.reportPurchases([purchase]),
      client.reportPurchases([purchase]),
    ]);
    expect(twice.map((results) => results.length)).toEqual([1, 0]);
    expect(await client.reportPurchases([purchase])).toEqual([]);
    expect(sent.map(({ body }) => body)).toEqual(
      Array.from({ length: 2 }, () => ({
        platform: "android",
        purchaseToken: "play-token-1",
        productId: "pro_monthly",
        userId: "play-id",
        attributionId: CLK_1,
      })),
    );
  });

  it("does not repeat one that went through reportConversion or a retry", async () => {
    const { client, sent, instance } = phone();
    await client.reportConversion({ purchaseToken: "direct" });
    instance.online = false;
    await client.reportConversion({ purchaseToken: "later" });
    instance.online = true;
    await client.retryPendingReports();
    const [direct, later] = ["direct", "later"].map((purchaseToken) => ({
      productId: "pro",
      purchaseToken,
    }));
    expect(await client.reportPurchases([direct!, later!])).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it("leaves out unpaid and old purchases, and ones without an id", async () => {
    const { client, sent } = phone();
    await client.reportPurchases([
      { ...purchase, purchaseState: "pending" },
      { ...purchase, transactionDate: NOW - 31 * DAY_MS },
      { productId: "pro_monthly", purchaseToken: null },
    ]);
    expect(sent).toEqual([]);
  });

  it("sends the transaction id on iOS, where the token is a signed document", async () => {
    const { client, sent } = phone({ platform: "ios" });
    await client.reportPurchases([
      { productId: "pro", transactionId: "2000001", purchaseToken: "eyJhbGciOi" },
    ]);
    expect(sent.map(({ body }) => body)).toEqual([{ platform: "ios", transactionId: "2000001" }]);
  });

  it("marks one-time products", async () => {
    const { client, sent } = phone();
    await client.reportPurchases([purchase], { purchaseKind: "one_time" });
    expect(sent[0]?.body).toMatchObject({ purchaseKind: "one_time", productId: "pro_monthly" });
  });
});

const referral: Referral = {
  partner: { name: "Ada" },
  discount: { percentOff: 20, duration: "repeating", months: 12 },
  promotionCode: null,
  mobileOffers: {
    appStoreOfferId: null,
    googlePlayOfferId: null,
    appStore: [{ productId: "pro_monthly", referralProductId: "pro_monthly.partner" }],
    googlePlay: [{ productId: "pro", basePlanId: "yearly", offerId: "br-launch" }],
    googlePlayProducts: [
      {
        productId: "pro",
        basePlanId: "monthly",
        referralProductId: "pro.partner",
        referralBasePlanId: "monthly-20",
      },
    ],
  },
};

/** What `getPurchaseAttribution` says to buy. */
async function ask(platform: MobilePlatform, productId: string, basePlanId?: string) {
  const client = createBetterRewardsClient({
    instanceUrl: "https://rewards.example.com",
    platform,
    storage: createMemoryStorage(),
    fetch: async () => Response.json(referral),
  });
  await openLink(client);
  const answer = await client.getPurchaseAttribution({ productId, basePlanId });
  return [answer?.productId, answer?.basePlanId, answer?.offerId];
}

const offers = (platform: MobilePlatform) => {
  const { client } = phone({ platform });
  return (productId: string, basePlanId?: string) =>
    client.offerFor(referral, { productId, basePlanId });
};

describe("offerFor", () => {
  it("names the App Store product to sell instead", () => {
    const offerFor = offers("ios");
    expect(offerFor("pro_monthly")).toEqual({
      productId: "pro_monthly.partner",
      basePlanId: null,
      offerId: null,
    });
    expect(offerFor("pro_yearly")).toBeNull();
  });

  it("names the Play product or the Play offer, per base plan", () => {
    const offerFor = offers("android");
    expect(offerFor("pro", "monthly")).toEqual({
      productId: "pro.partner",
      basePlanId: "monthly-20",
      offerId: null,
    });
    expect(offerFor("pro", "yearly")).toEqual({
      productId: "pro",
      basePlanId: "yearly",
      offerId: "br-launch",
    });
    expect(offerFor("credits")).toBeNull();
  });

  it("is null without a referral, or from an instance that reports no offers", () => {
    const { client } = phone();
    expect(client.offerFor(null, { productId: "pro" })).toBeNull();
    expect(
      client.offerFor({ ...referral, mobileOffers: undefined }, { productId: "pro" }),
    ).toBeNull();
  });

  it("is what getPurchaseAttribution says to buy", async () => {
    expect(await ask("ios", "pro_monthly")).toEqual([
      "pro_monthly.partner",
      null,
      "pro_monthly.partner",
    ]);
    expect(await ask("ios", "pro_yearly")).toEqual(["pro_yearly", null, null]);
    expect(await ask("android", "pro", "monthly")).toEqual(["pro.partner", "monthly-20", null]);
    expect(await ask("android", "pro", "yearly")).toEqual(["pro", "yearly", "br-launch"]);
    expect(await ask("android", "credits")).toEqual(["credits", null, null]);
  });
});
