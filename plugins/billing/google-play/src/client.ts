import { sign as cryptoSign } from "node:crypto";

export const GOOGLE_PLAY_API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3";
export const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";

export type GooglePlayServiceAccount = {
  clientEmail: string;
  privateKeyPem: string;
  tokenUri?: string;
};

export type GooglePlayMoney = {
  currencyCode: string;
  /** Whole units of the amount, serialized as a string by Google APIs (e.g. "12"). */
  units?: string;
  /** Nano (10^-9) units of the amount (e.g. 990000000 for 0.99). */
  nanos?: number;
};

export type GooglePlaySubscriptionLineItem = {
  productId: string;
  latestSuccessfulOrderId?: string;
  expiryTime?: string;
  basePlanId?: string;
  offerId?: string;
  autoRenewEnabled?: boolean;
  recurringPrice?: GooglePlayMoney;
};

export type GooglePlaySubscriptionV2 = {
  /** Resolved latest successful order id (`lineItems[0].latestSuccessfulOrderId ?? latestOrderId`). */
  latestOrderId: string;
  linkedPurchaseToken?: string;
  subscriptionState?: string;
  regionCode?: string;
  startTime?: string;
  obfuscatedExternalAccountId?: string;
  isTestPurchase: boolean;
  lineItems: GooglePlaySubscriptionLineItem[];
};

export type GooglePlayOrderLineItem = {
  productId?: string;
  total?: GooglePlayMoney;
  tax?: GooglePlayMoney;
};

export type GooglePlayOrder = {
  orderId: string;
  state?: string;
  /** Exact buyer-paid total for this order (0 for free trials, discounted price for intro/promo offers). */
  total?: GooglePlayMoney;
  /** The tax included in `total`. */
  tax?: GooglePlayMoney;
  lineItems: GooglePlayOrderLineItem[];
  /** Partial refunds (Play Console only), each with the amount refunded with tax and its tax. */
  partialRefunds?: { state?: string; total?: GooglePlayMoney; tax?: GooglePlayMoney }[];
};

export type GooglePlayVoidedPurchase = {
  orderId: string;
  purchaseToken: string;
  voidedTimeMillis?: string;
  voidedReason?: number;
  voidedSource?: number;
};

export type GooglePlayVoidedPurchasesRequest = {
  /** Inclusive start time in epoch milliseconds (Play retains up to 30 days). */
  startTime?: number;
  /** Exclusive end time in epoch milliseconds. */
  endTime?: number;
  maxResults?: number;
  token?: string;
  /** 0 = one-time purchases only; 1 = both one-time and subscription refunds (default: 1). */
  type?: 0 | 1;
};

export type GooglePlayVoidedPurchasesResponse = {
  voidedPurchases: GooglePlayVoidedPurchase[];
  nextPageToken: string | null;
};

export type GooglePlayProductPurchase = {
  orderId: string;
  purchaseState: number;
  purchaseTimeMillis?: string;
  obfuscatedExternalAccountId?: string;
  isTestPurchase: boolean;
};

export class GooglePlayApiError extends Error {
  readonly status: number;
  readonly apiMessage: string | null;

  constructor(status: number, apiMessage: string | null) {
    super(
      apiMessage
        ? `Google Play Developer API error ${status}: ${apiMessage}`
        : `Google Play Developer API error ${status}`,
    );
    this.name = "GooglePlayApiError";
    this.status = status;
    this.apiMessage = apiMessage;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Normalizes a PEM key string so env vars storing literal `\\n` work cleanly. */
export function normalizeGooglePem(pem: string): string {
  return pem.replaceAll("\\n", "\n").trim();
}

/** Parses a Google Cloud Service Account JSON key file into typed credentials. */
export function parseGooglePlayServiceAccountJson(rawJson: string): GooglePlayServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid Google Play Service Account JSON");
  }
  if (!isRecord(parsed)) {
    throw new Error("Google Play Service Account JSON must be an object");
  }
  const clientEmail = asString(parsed.client_email);
  const privateKey = asString(parsed.private_key);
  if (!clientEmail || !privateKey) {
    throw new Error("Google Play Service Account JSON must include client_email and private_key");
  }
  return {
    clientEmail,
    privateKeyPem: normalizeGooglePem(privateKey),
    tokenUri: asString(parsed.token_uri),
  };
}

/** Creates an RS256 OAuth2 JWT assertion for Google's Service Account token exchange. */
export function createGoogleServiceAccountJwt(
  account: GooglePlayServiceAccount,
  options: { nowSeconds?: number; ttlSeconds?: number } = {},
): string {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = Math.min(Math.max(options.ttlSeconds ?? 3600, 60), 3600);
  const audience = account.tokenUri ?? GOOGLE_OAUTH_TOKEN_URL;

  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: account.clientEmail,
      scope: GOOGLE_PLAY_SCOPE,
      aud: audience,
      iat: now,
      exp: now + ttl,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = cryptoSign("RSA-SHA256", Buffer.from(signingInput, "ascii"), {
    key: normalizeGooglePem(account.privateKeyPem),
  });
  return `${signingInput}.${signature.toString("base64url")}`;
}

export type GooglePlayClientOptions = {
  packageName: string;
  serviceAccount: GooglePlayServiceAccount;
  fetch?: typeof fetch;
  now?: () => Date;
};

export type GooglePlayClient = {
  readonly packageName: string;
  /** Checks Service Account OAuth2 + Play Console financial-data permissions on `packageName`. */
  verifyCredentials(): Promise<{ authenticated: true; packageName: string }>;
  /** Fetches a subscription purchase using Subscriptions v2 API. */
  getSubscriptionV2(purchaseToken: string): Promise<GooglePlaySubscriptionV2>;
  /** Fetches a one-time managed product purchase. */
  getProductPurchase(productId: string, purchaseToken: string): Promise<GooglePlayProductPurchase>;
  /** Fetches the exact paid order details (real total for $0 trials, intro offers, and one-time orders). */
  getOrder?(orderId: string): Promise<GooglePlayOrder>;
  /** Lists refunded/voided purchases (defaults to `type=1` covering both subscriptions and one-time orders). */
  listVoidedPurchases?(
    input?: GooglePlayVoidedPurchasesRequest,
  ): Promise<GooglePlayVoidedPurchasesResponse>;
};

async function extractApiError(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body)) {
      if (isRecord(body.error) && typeof body.error.message === "string") {
        return body.error.message;
      }
      if (typeof body.error_description === "string") return body.error_description;
      if (typeof body.error === "string") return body.error;
    }
  } catch {
    // Non-JSON response
  }
  return null;
}

function parseMoney(raw: unknown): GooglePlayMoney | undefined {
  if (!isRecord(raw)) return undefined;
  const currencyCode = asString(raw.currencyCode);
  if (!currencyCode) return undefined;
  return {
    currencyCode,
    units: asString(raw.units),
    nanos: asNumber(raw.nanos),
  };
}

export function createGooglePlayClient(options: GooglePlayClientOptions): GooglePlayClient {
  const packageName = options.packageName.trim();
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  let cachedToken: { token: string; expiresAtMs: number } | null = null;

  async function getAccessToken(): Promise<string> {
    const currentMs = now().getTime();
    if (cachedToken && cachedToken.expiresAtMs - 60_000 > currentMs) {
      return cachedToken.token;
    }
    const assertion = createGoogleServiceAccountJwt(options.serviceAccount, {
      nowSeconds: Math.floor(currentMs / 1000),
    });
    const tokenUrl = options.serviceAccount.tokenUri ?? GOOGLE_OAUTH_TOKEN_URL;
    const response = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
    });
    if (!response.ok) {
      throw new GooglePlayApiError(response.status, await extractApiError(response));
    }
    const body: unknown = await response.json();
    if (!isRecord(body) || typeof body.access_token !== "string") {
      throw new GooglePlayApiError(502, "Google OAuth token response missing access_token");
    }
    const expiresInSec = asNumber(body.expires_in) ?? 3600;
    cachedToken = {
      token: body.access_token,
      expiresAtMs: currentMs + expiresInSec * 1000,
    };
    return cachedToken.token;
  }

  async function requestJson(path: string): Promise<Record<string, unknown>> {
    const token = await getAccessToken();
    const response = await fetchImpl(`${GOOGLE_PLAY_API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      throw new GooglePlayApiError(response.status, await extractApiError(response));
    }
    const body: unknown = await response.json();
    if (!isRecord(body)) {
      throw new GooglePlayApiError(response.status, "Unexpected non-object JSON response");
    }
    return body;
  }

  return {
    packageName,

    async verifyCredentials() {
      await requestJson(
        `/applications/${encodeURIComponent(packageName)}/purchases/voidedpurchases?maxResults=1`,
      );
      return { authenticated: true, packageName };
    },

    async getSubscriptionV2(purchaseToken: string) {
      const body = await requestJson(
        `/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken.trim())}`,
      );
      const extIds = isRecord(body.externalAccountIdentifiers)
        ? body.externalAccountIdentifiers
        : undefined;
      const rawItems = Array.isArray(body.lineItems) ? body.lineItems.filter(isRecord) : [];
      const lineItems: GooglePlaySubscriptionLineItem[] = rawItems
        .map((item) => {
          const productId = asString(item.productId);
          if (!productId) return null;
          const autoRenew = isRecord(item.autoRenewingPlan) ? item.autoRenewingPlan : undefined;
          const offerDetails = isRecord(item.offerDetails) ? item.offerDetails : undefined;
          return {
            productId,
            latestSuccessfulOrderId: asString(item.latestSuccessfulOrderId),
            expiryTime: asString(item.expiryTime),
            basePlanId: asString(offerDetails?.basePlanId),
            offerId: asString(offerDetails?.offerId),
            autoRenewEnabled:
              typeof autoRenew?.autoRenewEnabled === "boolean"
                ? autoRenew.autoRenewEnabled
                : undefined,
            recurringPrice: parseMoney(autoRenew?.recurringPrice),
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      const latestOrderId = lineItems[0]?.latestSuccessfulOrderId ?? asString(body.latestOrderId);
      if (!latestOrderId) {
        throw new GooglePlayApiError(502, "SubscriptionPurchaseV2 missing latestOrderId");
      }

      return {
        latestOrderId,
        linkedPurchaseToken: asString(body.linkedPurchaseToken),
        subscriptionState: asString(body.subscriptionState),
        regionCode: asString(body.regionCode),
        startTime: asString(body.startTime),
        obfuscatedExternalAccountId: asString(extIds?.obfuscatedExternalAccountId),
        isTestPurchase: body.testPurchase !== undefined && body.testPurchase !== null,
        lineItems,
      };
    },

    async getProductPurchase(productId: string, purchaseToken: string) {
      const body = await requestJson(
        `/applications/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(productId.trim())}/tokens/${encodeURIComponent(purchaseToken.trim())}`,
      );
      const orderId = asString(body.orderId);
      if (!orderId) {
        throw new GooglePlayApiError(502, "ProductPurchase missing orderId");
      }
      return {
        orderId,
        purchaseState: asNumber(body.purchaseState) ?? 0,
        purchaseTimeMillis: asString(body.purchaseTimeMillis),
        obfuscatedExternalAccountId: asString(body.obfuscatedExternalAccountId),
        isTestPurchase: body.purchaseType === 0,
      };
    },

    async getOrder(orderId: string) {
      const body = await requestJson(
        `/applications/${encodeURIComponent(packageName)}/orders/${encodeURIComponent(orderId.trim())}`,
      );
      const rawItems = Array.isArray(body.lineItems) ? body.lineItems.filter(isRecord) : [];
      return {
        orderId: asString(body.orderId) ?? orderId.trim(),
        state: asString(body.state),
        total: parseMoney(body.total),
        tax: parseMoney(body.tax),
        partialRefunds: (isRecord(body.orderHistory) &&
        Array.isArray(body.orderHistory.partialRefundEvents)
          ? body.orderHistory.partialRefundEvents.filter(isRecord)
          : []
        ).map((event) => {
          const details = isRecord(event.refundDetails) ? event.refundDetails : {};
          return {
            state: asString(event.state),
            total: parseMoney(details.total),
            tax: parseMoney(details.tax),
          };
        }),
        lineItems: rawItems.map((item) => ({
          productId: asString(item.productId),
          total: parseMoney(item.total),
          tax: parseMoney(item.tax),
        })),
      };
    },

    async listVoidedPurchases(input: GooglePlayVoidedPurchasesRequest = {}) {
      const params = new URLSearchParams();
      params.set("type", String(input.type ?? 1));
      if (input.startTime !== undefined)
        params.set("startTime", String(Math.trunc(input.startTime)));
      if (input.endTime !== undefined) params.set("endTime", String(Math.trunc(input.endTime)));
      if (input.maxResults !== undefined) params.set("maxResults", String(input.maxResults));
      if (input.token) params.set("token", input.token);

      const body = await requestJson(
        `/applications/${encodeURIComponent(packageName)}/purchases/voidedpurchases?${params.toString()}`,
      );
      const rawVoided = Array.isArray(body.voidedPurchases)
        ? body.voidedPurchases.filter(isRecord)
        : [];
      const voidedPurchases: GooglePlayVoidedPurchase[] = [];
      for (const item of rawVoided) {
        const orderId = asString(item.orderId);
        const purchaseToken = asString(item.purchaseToken);
        if (!orderId || !purchaseToken) continue;
        voidedPurchases.push({
          orderId,
          purchaseToken,
          voidedTimeMillis: asString(item.voidedTimeMillis),
          voidedReason: asNumber(item.voidedReason),
          voidedSource: asNumber(item.voidedSource),
        });
      }
      const pagination = isRecord(body.tokenPagination) ? body.tokenPagination : undefined;
      return {
        voidedPurchases,
        nextPageToken: asString(pagination?.nextPageToken) ?? null,
      };
    },
  };
}
