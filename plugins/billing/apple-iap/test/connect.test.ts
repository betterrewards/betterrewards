import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AppStoreConnectApiError,
  createAppStoreConnectClient,
  createAppStoreConnectJwt,
} from "../src/index";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const credentials = { keyId: "TEAMKEY123", issuerId: "issuer-uuid", privateKeyPem };

type Call = { method: string; url: string; body: unknown; auth: string | null };

/** A fetch that answers by URL and records every request. */
function fakeFetch(routes: Record<string, (url: URL, body: unknown) => Response>) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url: url.toString(),
      body,
      auth: new Headers(init?.headers).get("authorization"),
    });
    // The longest route that matches, so "/v1/apps" does not answer "/v1/apps/x/…".
    const key = Object.keys(routes)
      .filter((route) => `${method} ${url.pathname}`.startsWith(route))
      .toSorted((a, b) => b.length - a.length)[0];
    if (!key)
      return new Response(JSON.stringify({ errors: [{ code: "NOT_FOUND" }] }), { status: 404 });
    return routes[key]!(url, body);
  };
  return { fetch, calls };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

/** A subscription price row in a territory, pointing at a price point. */
const price = (id: string, territory: string, point: string, extra: object = {}) => ({
  type: "subscriptionPrices",
  id,
  attributes: { startDate: null, planType: "UPFRONT", ...extra },
  relationships: {
    territory: { data: { type: "territories", id: territory } },
    subscriptionPricePoint: { data: { type: "subscriptionPricePoints", id: point } },
  },
});

describe("App Store Connect API client", () => {
  it("signs App Store Connect API tokens without a bundle id claim", () => {
    const token = createAppStoreConnectJwt(credentials, { nowSeconds: 1_800_000_000 });
    const [header, payload, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      alg: "ES256",
      kid: "TEAMKEY123",
      typ: "JWT",
    });
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString()) as Record<
      string,
      unknown
    >;
    expect(claims).toEqual({
      iss: "issuer-uuid",
      iat: 1_800_000_000,
      exp: 1_800_000_600,
      aud: "appstoreconnect-v1",
    });
    expect(
      cryptoVerify(
        "sha256",
        Buffer.from(`${header}.${payload}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
  });

  it("lists every subscription group's subscriptions, following pages", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /v1/apps": () => json({ data: [{ type: "apps", id: "app_1" }] }),
      "GET /v1/apps/app_1/subscriptionGroups": () =>
        json({
          data: [
            { type: "subscriptionGroups", id: "grp_1", attributes: { referenceName: "Plans" } },
          ],
        }),
      "GET /v1/subscriptionGroups/grp_1/subscriptions": (url) =>
        url.searchParams.get("cursor")
          ? json({
              data: [
                {
                  type: "subscriptions",
                  id: "sub_2",
                  attributes: {
                    name: "Pro yearly",
                    productId: "pro_yearly",
                    subscriptionPeriod: "ONE_YEAR",
                    state: "APPROVED",
                  },
                },
              ],
            })
          : json({
              data: [
                {
                  type: "subscriptions",
                  id: "sub_1",
                  attributes: {
                    name: "Pro monthly",
                    productId: "pro_monthly",
                    subscriptionPeriod: "ONE_MONTH",
                    state: "DEVELOPER_REMOVED_FROM_SALE",
                  },
                },
              ],
              links: {
                next: "https://api.appstoreconnect.apple.com/v1/subscriptionGroups/grp_1/subscriptions?cursor=2",
              },
            }),
    });
    const client = createAppStoreConnectClient({ ...credentials, fetch });

    expect(await client.findAppId("com.example.app")).toBe("app_1");
    expect(new URL(calls[0]!.url).searchParams.get("filter[bundleId]")).toBe("com.example.app");
    expect(calls[0]?.auth).toMatch(/^Bearer ey/);
    expect(await client.listSubscriptions("app_1")).toEqual([
      {
        id: "sub_1",
        productId: "pro_monthly",
        name: "Pro monthly",
        period: "ONE_MONTH",
        state: "DEVELOPER_REMOVED_FROM_SALE",
        groupId: "grp_1",
        groupName: "Plans",
      },
      {
        id: "sub_2",
        productId: "pro_yearly",
        name: "Pro yearly",
        period: "ONE_YEAR",
        state: "APPROVED",
        groupId: "grp_1",
        groupName: "Plans",
      },
    ]);
  });

  it("reads the price in effect today per territory, skipping scheduled and monthly-plan prices", async () => {
    const { fetch } = fakeFetch({
      "GET /v1/subscriptions/sub_1/prices": () =>
        json({
          data: [
            price("p1", "USA", "pp_usa_old"),
            price("p2", "USA", "pp_usa_now", { startDate: "2026-06-01" }),
            price("p3", "USA", "pp_usa_next", { startDate: "2027-01-01" }),
            price("p4", "USA", "pp_usa_monthly_plan", { planType: "MONTHLY" }),
            price("p5", "JPN", "pp_jpn"),
          ],
          included: [
            {
              type: "subscriptionPricePoints",
              id: "pp_usa_old",
              attributes: { customerPrice: "9.99" },
            },
            {
              type: "subscriptionPricePoints",
              id: "pp_usa_now",
              attributes: { customerPrice: "12.99" },
            },
            {
              type: "subscriptionPricePoints",
              id: "pp_usa_next",
              attributes: { customerPrice: "14.99" },
            },
            {
              type: "subscriptionPricePoints",
              id: "pp_usa_monthly_plan",
              attributes: { customerPrice: "1.99" },
            },
            {
              type: "subscriptionPricePoints",
              id: "pp_jpn",
              attributes: { customerPrice: "1500" },
            },
            { type: "territories", id: "USA", attributes: { currency: "USD" } },
            { type: "territories", id: "JPN", attributes: { currency: "JPY" } },
          ],
        }),
    });
    const client = createAppStoreConnectClient({ ...credentials, fetch });
    expect(await client.listCurrentPrices("sub_1", "2026-12-08")).toEqual([
      { territory: "USA", currency: "USD", customerPrice: "12.99", pricePointId: "pp_usa_now" },
      { territory: "JPN", currency: "JPY", customerPrice: "1500", pricePointId: "pp_jpn" },
    ]);
  });

  it("asks for price points ten territories at a time", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /v1/subscriptions/sub_1/pricePoints": (url) =>
        json({
          data: (url.searchParams.get("filter[territory]") ?? "").split(",").map((territory) => ({
            type: "subscriptionPricePoints",
            id: `pp_${territory}`,
            attributes: { customerPrice: "1.99" },
            relationships: { territory: { data: { type: "territories", id: territory } } },
          })),
        }),
    });
    const client = createAppStoreConnectClient({ ...credentials, fetch });
    const territories = Array.from({ length: 12 }, (_, i) => `T${String(i).padStart(2, "0")}`);
    const points = await client.listPricePoints("sub_1", territories);
    expect(points).toHaveLength(12);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1]!.url).searchParams.get("filter[territory]")).toBe("T10,T11");
  });

  it("creates one Pay As You Go introductory offer per territory, and deletes by id", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /v1/subscriptionIntroductoryOffers": () =>
        json({ data: { type: "subscriptionIntroductoryOffers", id: "intro_1" } }, 201),
      "DELETE /v1/subscriptionIntroductoryOffers/intro_1": () =>
        new Response(null, { status: 204 }),
      "GET /v1/subscriptions/sub_ref/introductoryOffers": () =>
        json({
          data: [
            {
              type: "subscriptionIntroductoryOffers",
              id: "intro_9",
              attributes: { offerMode: "FREE_TRIAL", duration: "ONE_WEEK", numberOfPeriods: 1 },
              relationships: { territory: { data: { type: "territories", id: "USA" } } },
            },
          ],
        }),
    });
    const client = createAppStoreConnectClient({ ...credentials, fetch });

    await expect(
      client.createIntroductoryOffer({
        subscriptionId: "sub_ref",
        territory: "USA",
        offerMode: "PAY_AS_YOU_GO",
        duration: "ONE_MONTH",
        numberOfPeriods: 3,
        pricePointId: "pp_usa_7_99",
      }),
    ).resolves.toEqual({ id: "intro_1" });
    expect(calls[0]?.body).toEqual({
      data: {
        type: "subscriptionIntroductoryOffers",
        attributes: { offerMode: "PAY_AS_YOU_GO", duration: "ONE_MONTH", numberOfPeriods: 3 },
        relationships: {
          subscription: { data: { type: "subscriptions", id: "sub_ref" } },
          territory: { data: { type: "territories", id: "USA" } },
          subscriptionPricePoint: { data: { type: "subscriptionPricePoints", id: "pp_usa_7_99" } },
        },
      },
    });

    await client.deleteIntroductoryOffer("intro_1");
    expect(calls[1]).toMatchObject({
      method: "DELETE",
      url: "https://api.appstoreconnect.apple.com/v1/subscriptionIntroductoryOffers/intro_1",
    });

    expect(await client.listIntroductoryOffers("sub_ref")).toEqual([
      {
        id: "intro_9",
        territory: "USA",
        offerMode: "FREE_TRIAL",
        duration: "ONE_WEEK",
        numberOfPeriods: 1,
        startDate: null,
        endDate: null,
        pricePointId: null,
      },
    ]);
  });

  it("reports Apple's error codes", async () => {
    const { fetch } = fakeFetch({
      "POST /v1/subscriptionIntroductoryOffers": () =>
        json(
          {
            errors: [
              {
                code: "ENTITY_ERROR.ATTRIBUTE.INVALID",
                detail: "Provided offer duration is not supported for this subscription.",
              },
            ],
          },
          409,
        ),
    });
    const client = createAppStoreConnectClient({ ...credentials, fetch });
    const error = await client
      .createIntroductoryOffer({
        subscriptionId: "sub_ref",
        territory: "USA",
        offerMode: "PAY_AS_YOU_GO",
        duration: "ONE_MONTH",
        numberOfPeriods: 3,
        pricePointId: "pp",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppStoreConnectApiError);
    expect(error).toMatchObject({
      status: 409,
      errors: [{ code: "ENTITY_ERROR.ATTRIBUTE.INVALID" }],
    });
  });

  it("lists apps and reads App Store Server Notification URLs", async () => {
    const { fetch } = fakeFetch({
      "GET /v1/apps/app_1": () =>
        json({
          data: {
            type: "apps",
            id: "app_1",
            attributes: {
              subscriptionStatusUrl: "https://api.example.com/apple",
              subscriptionStatusUrlVersion: "V2",
            },
          },
        }),
      "GET /v1/apps": () =>
        json({
          data: [
            {
              type: "apps",
              id: "app_1",
              attributes: { name: "Example", bundleId: "com.example.app" },
            },
          ],
        }),
    });
    const client = createAppStoreConnectClient({ ...credentials, fetch });

    expect(await client.listApps()).toEqual([
      { id: "app_1", bundleId: "com.example.app", name: "Example" },
    ]);
    expect(await client.getNotificationUrls("app_1")).toEqual({
      production: "https://api.example.com/apple",
      productionVersion: "V2",
      sandbox: null,
      sandboxVersion: null,
    });
  });
});
