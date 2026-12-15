import { sign as cryptoSign } from "node:crypto";
import { normalizePem } from "./client";

// App Store Connect API (api.appstoreconnect.apple.com), used to read the app's subscriptions and
// manage introductory offers. It needs a Team API key with the App Manager role: the In-App
// Purchase key the App Store Server API uses is not accepted here.

export const APP_STORE_CONNECT_API_BASE = "https://api.appstoreconnect.apple.com";

export type AppStoreConnectCredentials = {
  keyId: string;
  issuerId: string;
  /** PEM-encoded PKCS#8 ES256 private key (AuthKey_<KEYID>.p8 contents). Supports escaped `\n`. */
  privateKeyPem: string;
};

export type AppStoreConnectClientOptions = AppStoreConnectCredentials & {
  fetch?: typeof fetch;
  now?: () => Date;
};

/** Apple's subscription billing periods. */
export type AppStoreSubscriptionPeriod =
  | "ONE_WEEK"
  | "ONE_MONTH"
  | "TWO_MONTHS"
  | "THREE_MONTHS"
  | "SIX_MONTHS"
  | "ONE_YEAR";

export type AppStoreOfferDuration =
  | "THREE_DAYS"
  | "ONE_WEEK"
  | "TWO_WEEKS"
  | "ONE_MONTH"
  | "TWO_MONTHS"
  | "THREE_MONTHS"
  | "SIX_MONTHS"
  | "ONE_YEAR";

export type AppStoreOfferMode = "PAY_AS_YOU_GO" | "PAY_UP_FRONT" | "FREE_TRIAL";

export type AppStoreSubscription = {
  /** App Store Connect resource id (used in API paths). */
  id: string;
  productId: string;
  name: string;
  period: AppStoreSubscriptionPeriod | null;
  state: string | null;
  groupId: string;
  groupName: string;
};

export type AppStorePrice = {
  territory: string;
  currency: string | null;
  customerPrice: string;
  pricePointId: string;
};

export type AppStorePricePoint = { id: string; territory: string; customerPrice: string };

export type AppStoreIntroductoryOffer = {
  id: string;
  territory: string | null;
  offerMode: string | null;
  duration: string | null;
  numberOfPeriods: number | null;
  startDate: string | null;
  endDate: string | null;
  pricePointId: string | null;
};

export type AppStoreIntroductoryOfferInput = {
  subscriptionId: string;
  territory: string;
  offerMode: AppStoreOfferMode;
  duration: AppStoreOfferDuration;
  numberOfPeriods: number;
  /** Required for PAY_AS_YOU_GO and PAY_UP_FRONT. */
  pricePointId?: string;
};

export class AppStoreConnectApiError extends Error {
  readonly status: number;
  readonly errors: { code: string | null; detail: string | null }[];

  constructor(status: number, errors: { code: string | null; detail: string | null }[]) {
    const detail = errors
      .map((error) => [error.code, error.detail].filter(Boolean).join(": "))
      .filter(Boolean)
      .join(" | ");
    super(
      detail
        ? `App Store Connect API error ${status}: ${detail}`
        : `App Store Connect API error ${status}`,
    );
    this.name = "AppStoreConnectApiError";
    this.status = status;
    this.errors = errors;
  }
}

/** Where App Store Server Notifications go, per environment (null = not set). */
export type AppStoreNotificationUrls = {
  production: string | null;
  productionVersion: string | null;
  sandbox: string | null;
  sandboxVersion: string | null;
};

export type AppStoreConnectClient = {
  /** Apps the key can see, for picking the bundle id. */
  listApps(): Promise<{ id: string; bundleId: string; name: string }[]>;
  /** The app's App Store Connect id for a bundle id, or null when the key cannot see it. */
  findAppId(bundleId: string): Promise<string | null>;
  /** The app's App Store Server Notifications URLs (read only: the instance never sets them). */
  getNotificationUrls(appId: string): Promise<AppStoreNotificationUrls>;
  /** Every auto-renewable subscription of the app, with its group. */
  listSubscriptions(appId: string): Promise<AppStoreSubscription[]>;
  /** The price in effect today in each territory the subscription is sold in. */
  listCurrentPrices(subscriptionId: string, today?: string): Promise<AppStorePrice[]>;
  /** Every price point the subscription can use in these territories. */
  listPricePoints(subscriptionId: string, territories: string[]): Promise<AppStorePricePoint[]>;
  listIntroductoryOffers(subscriptionId: string): Promise<AppStoreIntroductoryOffer[]>;
  /** One territory per offer, as the API requires. */
  createIntroductoryOffer(input: AppStoreIntroductoryOfferInput): Promise<{ id: string }>;
  deleteIntroductoryOffer(id: string): Promise<void>;
};

/** ES256 JWT for a Team API key (`aud: appstoreconnect-v1`, no bundle id claim). */
export function createAppStoreConnectJwt(
  credentials: AppStoreConnectCredentials,
  options: { nowSeconds?: number; ttlSeconds?: number } = {},
): string {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  // Apple rejects tokens that live longer than 20 minutes.
  const ttl = Math.min(Math.max(options.ttlSeconds ?? 600, 30), 1200);
  const header = Buffer.from(
    JSON.stringify({ alg: "ES256", kid: credentials.keyId.trim(), typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: credentials.issuerId.trim(),
      iat: now,
      exp: now + ttl,
      aud: "appstoreconnect-v1",
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = cryptoSign("sha256", Buffer.from(signingInput, "ascii"), {
    key: normalizePem(credentials.privateKeyPem),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${signature.toString("base64url")}`;
}

type JsonApiResource = {
  type?: unknown;
  id?: unknown;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: unknown } | undefined>;
};

type JsonApiDocument = {
  data: JsonApiResource[];
  included: JsonApiResource[];
  next: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function relatedId(resource: JsonApiResource, name: string): string | null {
  const data = resource.relationships?.[name]?.data;
  return isRecord(data) ? str(data.id) : null;
}

function resources(value: unknown): JsonApiResource[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

const PERIODS: readonly AppStoreSubscriptionPeriod[] = [
  "ONE_WEEK",
  "ONE_MONTH",
  "TWO_MONTHS",
  "THREE_MONTHS",
  "SIX_MONTHS",
  "ONE_YEAR",
];

const asPeriod = (value: string | null): AppStoreSubscriptionPeriod | null =>
  PERIODS.find((period) => period === value) ?? null;

async function parseErrors(
  response: Response,
): Promise<{ code: string | null; detail: string | null }[]> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && Array.isArray(body.errors)) {
      return body.errors.filter(isRecord).map((error) => ({
        code: str(error.code),
        detail: str(error.detail) ?? str(error.title),
      }));
    }
  } catch {
    // Non-JSON error body.
  }
  return [];
}

export function createAppStoreConnectClient(
  options: AppStoreConnectClientOptions,
): AppStoreConnectClient {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  let cached: { token: string; expiresAt: number } | null = null;

  function token(): string {
    const nowMs = now().getTime();
    if (cached && cached.expiresAt - 60_000 > nowMs) return cached.token;
    const nowSeconds = Math.floor(nowMs / 1000);
    cached = {
      token: createAppStoreConnectJwt(options, { nowSeconds, ttlSeconds: 600 }),
      expiresAt: (nowSeconds + 600) * 1000,
    };
    return cached.token;
  }

  async function request(
    pathOrUrl: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<Response> {
    const url = pathOrUrl.startsWith("https://")
      ? pathOrUrl
      : `${APP_STORE_CONNECT_API_BASE}${pathOrUrl}`;
    const response = await fetchImpl(url, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token()}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (!response.ok)
      throw new AppStoreConnectApiError(response.status, await parseErrors(response));
    return response;
  }

  async function getDocument(pathOrUrl: string): Promise<JsonApiDocument> {
    const body: unknown = await (await request(pathOrUrl)).json();
    if (!isRecord(body)) return { data: [], included: [], next: null };
    const links = isRecord(body.links) ? body.links : {};
    return {
      data: resources(body.data),
      included: resources(body.included),
      next: str(links.next),
    };
  }

  /** Follows `links.next` until the last page (bounded, so a broken cursor cannot loop forever). */
  async function getAll(path: string, maxPages = 50): Promise<JsonApiDocument> {
    const all: JsonApiDocument = { data: [], included: [], next: null };
    let next: string | null = path;
    for (let page = 0; next && page < maxPages; page += 1) {
      const doc = await getDocument(next);
      all.data.push(...doc.data);
      all.included.push(...doc.included);
      next = doc.next;
    }
    return all;
  }

  return {
    async listApps() {
      const doc = await getAll("/v1/apps?fields[apps]=name,bundleId&limit=200");
      return doc.data
        .map((app) => ({
          id: str(app.id),
          bundleId: str(app.attributes?.bundleId),
          name: str(app.attributes?.name),
        }))
        .filter((app): app is { id: string; bundleId: string; name: string } =>
          Boolean(app.id && app.bundleId && app.name),
        );
    },

    async getNotificationUrls(appId) {
      const fields =
        "subscriptionStatusUrl,subscriptionStatusUrlVersion,subscriptionStatusUrlForSandbox,subscriptionStatusUrlVersionForSandbox";
      const body: unknown = await (
        await request(`/v1/apps/${encodeURIComponent(appId)}?fields[apps]=${fields}`)
      ).json();
      const attributes =
        isRecord(body) && isRecord(body.data) && isRecord(body.data.attributes)
          ? body.data.attributes
          : {};
      return {
        production: str(attributes.subscriptionStatusUrl),
        productionVersion: str(attributes.subscriptionStatusUrlVersion),
        sandbox: str(attributes.subscriptionStatusUrlForSandbox),
        sandboxVersion: str(attributes.subscriptionStatusUrlVersionForSandbox),
      };
    },

    async findAppId(bundleId) {
      const doc = await getDocument(
        `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId.trim())}&limit=2`,
      );
      return str(doc.data[0]?.id);
    },

    async listSubscriptions(appId) {
      const groups = await getAll(
        `/v1/apps/${encodeURIComponent(appId)}/subscriptionGroups?limit=200&fields[subscriptionGroups]=referenceName`,
      );
      const out: AppStoreSubscription[] = [];
      for (const group of groups.data) {
        const groupId = str(group.id);
        if (!groupId) continue;
        const groupName = str(group.attributes?.referenceName) ?? groupId;
        const subs = await getAll(
          `/v1/subscriptionGroups/${encodeURIComponent(groupId)}/subscriptions?limit=200&fields[subscriptions]=name,productId,state,subscriptionPeriod`,
        );
        for (const sub of subs.data) {
          const id = str(sub.id);
          const productId = str(sub.attributes?.productId);
          if (!id || !productId) continue;
          const period = str(sub.attributes?.subscriptionPeriod);
          out.push({
            id,
            productId,
            name: str(sub.attributes?.name) ?? productId,
            period: asPeriod(period),
            state: str(sub.attributes?.state),
            groupId,
            groupName,
          });
        }
      }
      return out;
    },

    async listCurrentPrices(subscriptionId, today = now().toISOString().slice(0, 10)) {
      const doc = await getAll(
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/prices?include=subscriptionPricePoint,territory&limit=200`,
      );
      const points = new Map<string, string>();
      const currencies = new Map<string, string>();
      for (const item of doc.included) {
        const id = str(item.id);
        if (!id) continue;
        if (item.type === "subscriptionPricePoints") {
          const price = str(item.attributes?.customerPrice);
          if (price) points.set(id, price);
        } else if (item.type === "territories") {
          const currency = str(item.attributes?.currency);
          if (currency) currencies.set(id, currency);
        }
      }
      // Scheduled changes are listed too: keep, per territory, the latest price already in effect.
      const current = new Map<string, { startDate: string; price: AppStorePrice }>();
      for (const row of doc.data) {
        const planType = str(row.attributes?.planType);
        if (planType && planType !== "UPFRONT") continue;
        const territory = relatedId(row, "territory");
        const pricePointId = relatedId(row, "subscriptionPricePoint");
        const customerPrice = pricePointId ? points.get(pricePointId) : undefined;
        if (!territory || !pricePointId || !customerPrice) continue;
        const startDate = str(row.attributes?.startDate) ?? "";
        if (startDate && startDate > today) continue;
        const seen = current.get(territory);
        if (seen && seen.startDate >= startDate) continue;
        current.set(territory, {
          startDate,
          price: {
            territory,
            currency: currencies.get(territory) ?? null,
            customerPrice,
            pricePointId,
          },
        });
      }
      return [...current.values()].map((entry) => entry.price);
    },

    async listPricePoints(subscriptionId, territories) {
      const out: AppStorePricePoint[] = [];
      // About 800 points per territory: ten territories fill one 8000-row page.
      for (let i = 0; i < territories.length; i += 10) {
        const batch = territories.slice(i, i + 10);
        const doc = await getAll(
          `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/pricePoints?filter[territory]=${batch.map(encodeURIComponent).join(",")}&include=territory&fields[subscriptionPricePoints]=customerPrice,territory&limit=8000`,
        );
        for (const point of doc.data) {
          const id = str(point.id);
          const territory = relatedId(point, "territory");
          const customerPrice = str(point.attributes?.customerPrice);
          if (id && territory && customerPrice) out.push({ id, territory, customerPrice });
        }
      }
      return out;
    },

    async listIntroductoryOffers(subscriptionId) {
      const doc = await getAll(
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/introductoryOffers?include=territory,subscriptionPricePoint&limit=200`,
      );
      return doc.data
        .map((offer) => {
          const id = str(offer.id);
          if (!id) return null;
          const periods = offer.attributes?.numberOfPeriods;
          return {
            id,
            territory: relatedId(offer, "territory"),
            offerMode: str(offer.attributes?.offerMode),
            duration: str(offer.attributes?.duration),
            numberOfPeriods: typeof periods === "number" ? periods : null,
            startDate: str(offer.attributes?.startDate),
            endDate: str(offer.attributes?.endDate),
            pricePointId: relatedId(offer, "subscriptionPricePoint"),
          };
        })
        .filter((offer): offer is AppStoreIntroductoryOffer => offer !== null);
    },

    async createIntroductoryOffer(input) {
      const response = await request("/v1/subscriptionIntroductoryOffers", {
        method: "POST",
        body: {
          data: {
            type: "subscriptionIntroductoryOffers",
            attributes: {
              offerMode: input.offerMode,
              duration: input.duration,
              numberOfPeriods: input.numberOfPeriods,
            },
            relationships: {
              subscription: { data: { type: "subscriptions", id: input.subscriptionId } },
              territory: { data: { type: "territories", id: input.territory } },
              ...(input.pricePointId
                ? {
                    subscriptionPricePoint: {
                      data: { type: "subscriptionPricePoints", id: input.pricePointId },
                    },
                  }
                : {}),
            },
          },
        },
      });
      const body: unknown = await response.json();
      const id = isRecord(body) && isRecord(body.data) ? str(body.data.id) : null;
      if (!id) throw new AppStoreConnectApiError(502, [{ code: null, detail: "Missing offer id" }]);
      return { id };
    },

    async deleteIntroductoryOffer(id) {
      await request(`/v1/subscriptionIntroductoryOffers/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
  };
}
