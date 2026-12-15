import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  classifyGooglePlayOneTimeNotification,
  classifyGooglePlaySubscriptionNotification,
  createGooglePlayClient,
  createGoogleServiceAccountJwt,
  GOOGLE_PLAY_ONE_TIME_NOTIFICATION,
  GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION,
  googlePlayCustomerKey,
  googlePlayMicrosToMinor,
  googlePlayMoneyToMinor,
  googlePlayPaymentKey,
  GooglePlayRtdnError,
  isObfuscatedAccountId,
  parseGooglePlayPubSubEnvelope,
  parseGooglePlayServiceAccountJson,
  verifyGooglePlayWebhookToken,
} from "../src/index";

describe("@betterrewards/google-play helpers", () => {
  it("validates obfuscatedAccountId length and whitespace constraints", () => {
    expect(isObfuscatedAccountId("clk_0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isObfuscatedAccountId("a".repeat(64))).toBe(true);
    expect(isObfuscatedAccountId("a".repeat(65))).toBe(false);
    expect(isObfuscatedAccountId("bad id")).toBe(false);
    expect(isObfuscatedAccountId("")).toBe(false);
  });

  it("formats deterministic keys and converts Money + micros across currency precisions", () => {
    expect(googlePlayPaymentKey("GPA.1234-5678-9012-34567")).toBe("gplay:GPA.1234-5678-9012-34567");
    expect(googlePlayCustomerKey("tok_abc")).toBe("gplay:tok_abc");
    expect(googlePlayMicrosToMinor(9_990_000, "USD")).toBe(999);
    expect(googlePlayMicrosToMinor(1_000_000_000, "JPY")).toBe(1000);
    expect(googlePlayMicrosToMinor(5_000_000, "KWD")).toBe(5000);
    expect(googlePlayMoneyToMinor({ currencyCode: "USD", units: "12", nanos: 990_000_000 })).toBe(
      1299,
    );
    expect(googlePlayMoneyToMinor({ currencyCode: "JPY", units: "1200", nanos: 0 })).toBe(1200);
    expect(googlePlayMoneyToMinor({ currencyCode: "KWD", units: "4", nanos: 500_000_000 })).toBe(
      4500,
    );
  });

  it("classifies Google Play RTDN subscription and one-time notification types", () => {
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED),
    ).toBe("earning");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RENEWED),
    ).toBe("earning");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.REVOKED),
    ).toBe("subscription_ended");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.EXPIRED),
    ).toBe("subscription_ended");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.CANCELED),
    ).toBe("ignore");
    expect(classifyGooglePlayOneTimeNotification(GOOGLE_PLAY_ONE_TIME_NOTIFICATION.PURCHASED)).toBe(
      "earning",
    );
    expect(classifyGooglePlayOneTimeNotification(GOOGLE_PLAY_ONE_TIME_NOTIFICATION.CANCELED)).toBe(
      "reversal",
    );
  });
});

describe("@betterrewards/google-play RTDN envelope & webhook auth", () => {
  it("parses Pub/Sub push envelopes and verifies shared webhook tokens", () => {
    const inner = {
      version: "1.0",
      packageName: "com.hardhackerlabs.murmur",
      eventTimeMillis: "1795000000000",
      subscriptionNotification: {
        version: "1.0",
        notificationType: GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED,
        purchaseToken: "gp_tok_123",
        subscriptionId: "pro_monthly",
      },
    };
    const envelope = JSON.stringify({
      message: {
        messageId: "msg_1001",
        publishTime: "2026-11-27T10:00:00Z",
        data: Buffer.from(JSON.stringify(inner)).toString("base64"),
      },
      subscription: "projects/murmur/subscriptions/rtdn-push",
    });

    const parsed = parseGooglePlayPubSubEnvelope(envelope, {
      expectedPackageName: "com.hardhackerlabs.murmur",
    });
    expect(parsed.messageId).toBe("msg_1001");
    expect(parsed.notification.subscriptionNotification).toMatchObject({
      notificationType: 4,
      purchaseToken: "gp_tok_123",
      subscriptionId: "pro_monthly",
    });

    expect(() =>
      parseGooglePlayPubSubEnvelope(envelope, { expectedPackageName: "com.other.app" }),
    ).toThrowError(GooglePlayRtdnError);

    const reqQuery = new Request(
      "https://rewards.example.com/api/webhooks/billing/google_play?token=sec1",
    );
    expect(verifyGooglePlayWebhookToken(reqQuery, "sec1")).toBe(true);
    expect(verifyGooglePlayWebhookToken(reqQuery, "wrong")).toBe(false);

    const reqBearer = new Request("https://rewards.example.com/api/webhooks/billing/google_play", {
      headers: { authorization: "Bearer sec1" },
    });
    expect(verifyGooglePlayWebhookToken(reqBearer, "sec1")).toBe(true);
  });
});

describe("@betterrewards/google-play Service Account JWT & API client", () => {
  it("signs an RS256 OAuth2 JWT, caches access token, and parses Subscriptions v2", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const account = parseGooglePlayServiceAccountJson(
      JSON.stringify({
        client_email: "play-billing@murmur.iam.gserviceaccount.com",
        private_key: privateKeyPem,
      }),
    );

    const jwt = createGoogleServiceAccountJwt(account, { nowSeconds: 1_795_000_000 });
    const [h, p, s] = jwt.split(".");
    expect(
      cryptoVerify(
        "RSA-SHA256",
        Buffer.from(`${h}.${p}`, "ascii"),
        publicKey,
        Buffer.from(s!, "base64url"),
      ),
    ).toBe(true);

    let oauthCalls = 0;
    const client = createGooglePlayClient({
      packageName: "com.hardhackerlabs.murmur",
      serviceAccount: account,
      fetch: async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("oauth2.googleapis.com")) {
          oauthCalls += 1;
          return new Response(JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }), {
            status: 200,
          });
        }
        if (url.includes("/purchases/voidedpurchases")) {
          if (url.includes("type=1")) {
            return new Response(
              JSON.stringify({
                voidedPurchases: [
                  {
                    purchaseToken: "gp_tok_voided",
                    orderId: "GPA.9999-0000-1111-22222",
                    voidedTimeMillis: "1795005000000",
                    voidedReason: 1,
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ voidedPurchases: [] }), { status: 200 });
        }
        if (url.includes("/orders/GPA.3333-4444-5555-66666..1")) {
          return new Response(
            JSON.stringify({
              orderId: "GPA.3333-4444-5555-66666..1",
              purchaseToken: "gp_tok_123",
              state: "PROCESSED",
              total: { currencyCode: "USD", units: "4", nanos: 990_000_000 },
              tax: { currencyCode: "USD", units: "0", nanos: 0 },
              lineItems: [
                {
                  productId: "pro_monthly",
                  total: { currencyCode: "USD", units: "4", nanos: 990_000_000 },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/purchases/subscriptionsv2/tokens/gp_tok_123")) {
          return new Response(
            JSON.stringify({
              latestOrderId: "GPA.3333-4444-5555-66666",
              subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
              externalAccountIdentifiers: {
                obfuscatedExternalAccountId: "clk_0123456789abcdef0123456789abcdef",
              },
              testPurchase: {},
              lineItems: [
                {
                  productId: "pro_monthly",
                  latestSuccessfulOrderId: "GPA.3333-4444-5555-66666..1",
                  offerDetails: { basePlanId: "monthly", offerId: "partner-20-off" },
                  autoRenewingPlan: {
                    autoRenewEnabled: true,
                    recurringPrice: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    expect(await client.verifyCredentials()).toEqual({
      authenticated: true,
      packageName: "com.hardhackerlabs.murmur",
    });
    const sub = await client.getSubscriptionV2("gp_tok_123");
    // Prefers lineItems[0].latestSuccessfulOrderId over deprecated root latestOrderId.
    expect(sub.latestOrderId).toBe("GPA.3333-4444-5555-66666..1");
    expect(sub.isTestPurchase).toBe(true);
    expect(sub.obfuscatedExternalAccountId).toBe("clk_0123456789abcdef0123456789abcdef");
    expect(sub.lineItems[0]?.offerId).toBe("partner-20-off");
    expect(sub.lineItems[0]?.autoRenewEnabled).toBe(true);
    expect(googlePlayMoneyToMinor(sub.lineItems[0]!.recurringPrice!)).toBe(999);

    const order = await client.getOrder!("GPA.3333-4444-5555-66666..1");
    expect(order.orderId).toBe("GPA.3333-4444-5555-66666..1");
    expect(googlePlayMoneyToMinor(order.total!)).toBe(499);

    const voided = await client.listVoidedPurchases!({ type: 1 });
    expect(voided.voidedPurchases).toHaveLength(1);
    expect(voided.voidedPurchases[0]?.orderId).toBe("GPA.9999-0000-1111-22222");

    // Token was cached across all API calls.
    expect(oauthCalls).toBe(1);
  });
});

describe("@betterrewards/google-play catalog and offers", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = parseGooglePlayServiceAccountJson(
    JSON.stringify({
      client_email: "catalog@example-project.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    }),
  );

  /** Answers OAuth and the given Play routes ("METHOD path-suffix"), recording requests. */
  function client(routes: Record<string, (url: URL, body: unknown) => Response>) {
    const calls: { method: string; url: URL; body: unknown }[] = [];
    const play = createGooglePlayClient({
      packageName: "com.example.app",
      serviceAccount: account,
      fetch: async (input, init) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input : input.url,
        );
        if (url.hostname === "oauth2.googleapis.com") {
          return new Response(JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }));
        }
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
        calls.push({ method, url, body });
        const key = Object.keys(routes).find((route) => {
          const [routeMethod, suffix] = route.split(" ");
          return routeMethod === method && url.pathname.endsWith(suffix ?? "");
        });
        return key
          ? routes[key]!(url, body)
          : new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      },
    });
    return { play, calls };
  }

  it("lists subscriptions with each base plan's billing period, regions and a US price", async () => {
    const { play, calls } = client({
      "GET /applications/com.example.app/subscriptions": (url) =>
        url.searchParams.get("pageToken")
          ? new Response(JSON.stringify({ subscriptions: [] }))
          : new Response(
              JSON.stringify({
                subscriptions: [
                  {
                    productId: "pro",
                    listings: [{ languageCode: "en-US", title: "Pro" }],
                    basePlans: [
                      {
                        basePlanId: "monthly",
                        state: "ACTIVE",
                        autoRenewingBasePlanType: { billingPeriodDuration: "P1M" },
                        regionalConfigs: [
                          { regionCode: "JP", price: { currencyCode: "JPY", units: "1500" } },
                          {
                            regionCode: "US",
                            price: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
                          },
                        ],
                      },
                      { basePlanId: "prepaid", state: "DRAFT", prepaidBasePlanType: {} },
                    ],
                  },
                ],
                nextPageToken: "page2",
              }),
            ),
    });
    expect(await play.listSubscriptions()).toEqual([
      {
        productId: "pro",
        name: "Pro",
        basePlans: [
          {
            basePlanId: "monthly",
            state: "ACTIVE",
            billingPeriod: "P1M",
            regionCodes: ["JP", "US"],
            referencePrice: {
              regionCode: "US",
              price: { currencyCode: "USD", units: "9", nanos: 990_000_000 },
            },
          },
          {
            basePlanId: "prepaid",
            state: "DRAFT",
            billingPeriod: null,
            regionCodes: [],
            referencePrice: null,
          },
        ],
      },
    ]);
    expect(calls.map((call) => call.url.searchParams.get("pageToken"))).toEqual([null, "page2"]);
  });

  it("reads the latest regions version from a price conversion", async () => {
    const { play, calls } = client({
      "POST /applications/com.example.app/pricing:convertRegionPrices": () =>
        new Response(JSON.stringify({ regionVersion: { version: "2026/01" } })),
    });
    await expect(play.getRegionsVersion()).resolves.toBe("2026/01");
    expect(calls[0]?.body).toEqual({ price: { currencyCode: "USD", units: "1" } });
  });

  it("creates a developer-determined percentage offer, activates and deactivates it", async () => {
    const base = "/applications/com.example.app/subscriptions/pro/basePlans/monthly/offers";
    const { play, calls } = client({
      [`POST ${base}`]: (_url, body) =>
        new Response(JSON.stringify({ ...(body as object), state: "DRAFT" })),
      [`POST ${base}/br-launch-2000-3:activate`]: () =>
        new Response(JSON.stringify({ state: "ACTIVE" })),
      [`POST ${base}/br-launch-2000-3:deactivate`]: () =>
        new Response(JSON.stringify({ state: "INACTIVE" })),
      [`GET ${base}/br-launch-2000-3`]: () =>
        new Response(
          JSON.stringify({
            offerId: "br-launch-2000-3",
            state: "ACTIVE",
            offerTags: [{ tag: "betterrewards" }],
          }),
        ),
    });

    const created = await play.createDiscountOffer({
      productId: "pro",
      basePlanId: "monthly",
      offerId: "br-launch-2000-3",
      regionsVersion: "2026/01",
      regionCodes: ["US", "JP"],
      phase: { duration: "P1M", recurrenceCount: 3, relativeDiscount: 0.2 },
      tags: ["betterrewards"],
    });
    expect(created).toEqual({
      offerId: "br-launch-2000-3",
      state: "DRAFT",
      tags: ["betterrewards"],
    });
    expect(calls[0]?.url.searchParams.get("offerId")).toBe("br-launch-2000-3");
    expect(calls[0]?.url.searchParams.get("regionsVersion.version")).toBe("2026/01");
    expect(calls[0]?.body).toMatchObject({
      packageName: "com.example.app",
      productId: "pro",
      basePlanId: "monthly",
      offerId: "br-launch-2000-3",
      phases: [
        {
          duration: "P1M",
          recurrenceCount: 3,
          regionalConfigs: [
            { regionCode: "US", relativeDiscount: 0.2 },
            { regionCode: "JP", relativeDiscount: 0.2 },
          ],
          otherRegionsConfig: { relativeDiscount: 0.2 },
        },
      ],
      regionalConfigs: [
        { regionCode: "US", newSubscriberAvailability: true },
        { regionCode: "JP", newSubscriberAvailability: true },
      ],
      offerTags: [{ tag: "betterrewards" }],
    });
    // No eligibility rule: the app decides who gets a developer-determined offer.
    expect(calls[0]?.body).not.toHaveProperty("targeting");

    await play.activateOffer("pro", "monthly", "br-launch-2000-3");
    await play.deactivateOffer("pro", "monthly", "br-launch-2000-3");
    expect(
      calls.slice(1).map((call) => `${call.method} ${call.url.pathname.split("/").pop()}`),
    ).toEqual(["POST br-launch-2000-3:activate", "POST br-launch-2000-3:deactivate"]);

    await expect(play.getOffer("pro", "monthly", "br-launch-2000-3")).resolves.toEqual({
      offerId: "br-launch-2000-3",
      state: "ACTIVE",
      tags: ["betterrewards"],
    });
    await expect(play.getOffer("pro", "monthly", "br-missing")).resolves.toBeNull();
  });
});
