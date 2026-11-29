import { randomUUID, sign as cryptoSign } from "node:crypto";
import type { AppleEnvironment } from "./jws";

export const APPLE_PRODUCTION_API_BASE = "https://api.storekit.itunes.apple.com";
export const APPLE_SANDBOX_API_BASE = "https://api.storekit-sandbox.itunes.apple.com";

export type AppleApiCredentials = {
  keyId: string;
  issuerId: string;
  bundleId: string;
  /** PEM-encoded PKCS#8 ES256 private key (.p8 contents). Supports escaped `\n`. */
  privateKeyPem: string;
};

export type AppleAppStoreClientOptions = AppleApiCredentials & {
  environment: AppleEnvironment;
  fetch?: typeof fetch;
  now?: () => Date;
};

export class AppleAppStoreApiError extends Error {
  readonly status: number;
  readonly errorCode: number | null;
  readonly errorMessage: string | null;

  constructor(status: number, errorCode: number | null, errorMessage: string | null) {
    super(
      errorMessage
        ? `Apple App Store API error ${status} (${errorCode ?? "unknown"}): ${errorMessage}`
        : `Apple App Store API error ${status}`,
    );
    this.name = "AppleAppStoreApiError";
    this.status = status;
    this.errorCode = errorCode;
    this.errorMessage = errorMessage;
  }
}

/** Normalizes a PEM key string so env vars storing literal `\\n` work cleanly. */
export function normalizePem(pem: string): string {
  return pem.replaceAll("\\n", "\n").trim();
}

export type ApplePromotionalOfferSignatureInput = {
  bundleId: string;
  keyId: string;
  privateKeyPem: string;
  productId: string;
  offerId: string;
  /** StoreKit 2 `appAccountToken` UUID (lowercased) or empty string if unused. */
  appAccountToken?: string | null;
  /** Optional lowercase UUID v4 nonce (defaults to randomUUID()). */
  nonce?: string;
  /** Optional epoch milliseconds timestamp (defaults to Date.now()). */
  timestamp?: number;
};

export type ApplePromotionalOfferSignature = {
  keyId: string;
  offerId: string;
  productId: string;
  appAccountToken: string;
  nonce: string;
  timestamp: number;
  /** Base64-encoded ASN.1 DER ECDSA-SHA256 signature matching StoreKit 2 PromotionalOffer. */
  signature: string;
};

/**
 * Generates an Apple StoreKit 2 Promotional Offer signature matching Apple's official
 * `PromotionalOfferSignatureCreator` specification (`\u2063` separator, ASN.1 DER ECDSA-SHA256).
 */
export function signApplePromotionalOffer(
  input: ApplePromotionalOfferSignatureInput,
): ApplePromotionalOfferSignature {
  const keyId = input.keyId.trim();
  const bundleId = input.bundleId.trim();
  const productId = input.productId.trim();
  const offerId = input.offerId.trim();
  const appAccountToken = input.appAccountToken?.trim().toLowerCase() ?? "";
  const nonce = (input.nonce ?? randomUUID()).trim().toLowerCase();
  const timestamp = input.timestamp ?? Date.now();

  const payload = [
    bundleId,
    keyId,
    productId,
    offerId,
    appAccountToken,
    nonce,
    String(timestamp),
  ].join("\u2063");

  const signature = cryptoSign("sha256", Buffer.from(payload, "utf8"), {
    key: normalizePem(input.privateKeyPem),
    dsaEncoding: "der",
  }).toString("base64");

  return {
    keyId,
    offerId,
    productId,
    appAccountToken,
    nonce,
    timestamp,
    signature,
  };
}

/**
 * Creates a short-lived ES256 JWT for the App Store Server API (`aud: "appstoreconnect-v1"`).
 * Apple allows tokens valid up to 60 minutes; defaults to 5 minutes.
 */
export function createAppleApiJwt(
  credentials: AppleApiCredentials,
  options: { nowSeconds?: number; ttlSeconds?: number } = {},
): string {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = Math.min(Math.max(options.ttlSeconds ?? 300, 30), 3600);
  const header = Buffer.from(
    JSON.stringify({ alg: "ES256", kid: credentials.keyId.trim(), typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: credentials.issuerId.trim(),
      iat: now,
      exp: now + ttl,
      aud: "appstoreconnect-v1",
      bid: credentials.bundleId.trim(),
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = cryptoSign("sha256", Buffer.from(signingInput, "ascii"), {
    key: normalizePem(credentials.privateKeyPem),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${signature.toString("base64url")}`;
}

export type AppleTestNotificationResponse = {
  testNotificationToken: string;
};

export type AppleTestNotificationStatusResponse = {
  signedPayload?: string;
  sendAttempts?: Array<{ attemptDate?: number; sendAttemptResult?: string }>;
};

export type AppleTransactionInfoResponse = {
  signedTransactionInfo: string;
};

export type AppleNotificationHistoryRequest = {
  /** Start of the query window in epoch milliseconds (inclusive). */
  startDate: number;
  /** End of the query window in epoch milliseconds (inclusive, max 180d after startDate). */
  endDate: number;
  /** Optional pagination token returned by a previous page. */
  paginationToken?: string;
  /** Optional filter for a single notificationType (e.g. "DID_RENEW", "REFUND"). */
  notificationType?: string;
  /** If true, returns only notifications that failed to reach the server URL. */
  onlyFailures?: boolean;
};

export type AppleNotificationHistoryItem = {
  signedPayload: string;
  sendAttempts: Array<{ attemptDate?: number; sendAttemptResult?: string }>;
};

export type AppleNotificationHistoryResponse = {
  paginationToken: string | null;
  hasMore: boolean;
  notificationHistory: AppleNotificationHistoryItem[];
};

export type AppleAuthCheckResult = {
  authenticated: true;
  environment: AppleEnvironment;
  bundleId: string;
};

export type AppleAppStoreClient = {
  readonly baseUrl: string;
  readonly environment: AppleEnvironment;
  /** Verifies that the .p8 key, Key ID, Issuer ID, and Bundle ID authenticate with Apple. */
  verifyCredentials(): Promise<AppleAuthCheckResult>;
  /** Triggers Apple to send a signed TEST notification to the configured Server URL. */
  requestTestNotification(): Promise<AppleTestNotificationResponse>;
  /** Checks delivery status of a previously requested TEST notification. */
  getTestNotificationStatus(token: string): Promise<AppleTestNotificationStatusResponse>;
  /** Fetches a single signed transaction by Apple transactionId. */
  getTransactionInfo(transactionId: string): Promise<AppleTransactionInfoResponse>;
  /** Fetches historical App Store Server Notifications V2 sent for this app (max 20/page). */
  getNotificationHistory(
    input: AppleNotificationHistoryRequest,
  ): Promise<AppleNotificationHistoryResponse>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

async function parseErrorBody(
  response: Response,
): Promise<{ errorCode: number | null; errorMessage: string | null }> {
  try {
    const data: unknown = await response.json();
    if (isRecord(data)) {
      return {
        errorCode: typeof data.errorCode === "number" ? data.errorCode : null,
        errorMessage: typeof data.errorMessage === "string" ? data.errorMessage : null,
      };
    }
  } catch {
    // Non-JSON error body (e.g. 401 Unauthenticated).
  }
  return { errorCode: null, errorMessage: null };
}

export function createAppleAppStoreClient(
  options: AppleAppStoreClientOptions,
): AppleAppStoreClient {
  const baseUrl =
    options.environment === "Production" ? APPLE_PRODUCTION_API_BASE : APPLE_SANDBOX_API_BASE;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());

  function authHeader(): string {
    const token = createAppleApiJwt(options, { nowSeconds: Math.floor(now().getTime() / 1000) });
    return `Bearer ${token}`;
  }

  async function requestJson(
    path: string,
    init: RequestInit = {},
  ): Promise<Record<string, unknown>> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", authHeader());
    const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    if (!response.ok) {
      const { errorCode, errorMessage } = await parseErrorBody(response);
      throw new AppleAppStoreApiError(response.status, errorCode, errorMessage);
    }
    const body: unknown = await response.json();
    if (!isRecord(body)) {
      throw new AppleAppStoreApiError(response.status, null, "Unexpected non-object JSON response");
    }
    return body;
  }

  return {
    baseUrl,
    environment: options.environment,

    async verifyCredentials() {
      // Querying transaction "0" returns 400 (errorCode 4000006 Invalid transaction id) when
      // JWT + key + issuer + bundleId are accepted, and 401 when authentication fails.
      const response = await fetchImpl(`${baseUrl}/inApps/v1/transactions/0`, {
        headers: { Authorization: authHeader() },
      });
      if (response.status === 401 || response.status === 403) {
        const { errorCode, errorMessage } = await parseErrorBody(response);
        throw new AppleAppStoreApiError(response.status, errorCode, errorMessage);
      }
      if (!response.ok) {
        const { errorCode, errorMessage } = await parseErrorBody(response);
        if (response.status === 400 && errorCode === 4000006) {
          return {
            authenticated: true,
            environment: options.environment,
            bundleId: options.bundleId.trim(),
          };
        }
        if (response.status === 404 && errorCode === 4040010) {
          return {
            authenticated: true,
            environment: options.environment,
            bundleId: options.bundleId.trim(),
          };
        }
        throw new AppleAppStoreApiError(response.status, errorCode, errorMessage);
      }
      return {
        authenticated: true,
        environment: options.environment,
        bundleId: options.bundleId.trim(),
      };
    },

    async requestTestNotification() {
      const body = await requestJson("/inApps/v1/notifications/test", { method: "POST" });
      if (typeof body.testNotificationToken !== "string") {
        throw new AppleAppStoreApiError(502, null, "Missing testNotificationToken in response");
      }
      return { testNotificationToken: body.testNotificationToken };
    },

    async getTestNotificationStatus(token: string) {
      const body = await requestJson(
        `/inApps/v1/notifications/test/${encodeURIComponent(token.trim())}`,
      );
      return {
        signedPayload: typeof body.signedPayload === "string" ? body.signedPayload : undefined,
        sendAttempts: Array.isArray(body.sendAttempts)
          ? body.sendAttempts.filter(isRecord).map((entry) => ({
              attemptDate: typeof entry.attemptDate === "number" ? entry.attemptDate : undefined,
              sendAttemptResult:
                typeof entry.sendAttemptResult === "string" ? entry.sendAttemptResult : undefined,
            }))
          : undefined,
      };
    },

    async getTransactionInfo(transactionId: string) {
      const body = await requestJson(
        `/inApps/v1/transactions/${encodeURIComponent(transactionId.trim())}`,
      );
      if (typeof body.signedTransactionInfo !== "string") {
        throw new AppleAppStoreApiError(502, null, "Missing signedTransactionInfo in response");
      }
      return { signedTransactionInfo: body.signedTransactionInfo };
    },

    async getNotificationHistory(input: AppleNotificationHistoryRequest) {
      const qs = input.paginationToken
        ? `?paginationToken=${encodeURIComponent(input.paginationToken)}`
        : "";
      const payload: Record<string, unknown> = {
        startDate: Math.trunc(input.startDate),
        endDate: Math.trunc(input.endDate),
      };
      if (input.notificationType) payload.notificationType = input.notificationType;
      if (input.onlyFailures !== undefined) payload.onlyFailures = input.onlyFailures;

      const body = await requestJson(`/inApps/v1/notifications/history${qs}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      const rawHistory = Array.isArray(body.notificationHistory) ? body.notificationHistory : [];
      const notificationHistory: AppleNotificationHistoryItem[] = [];
      for (const entry of rawHistory) {
        if (!isRecord(entry) || typeof entry.signedPayload !== "string") continue;
        const sendAttempts = Array.isArray(entry.sendAttempts)
          ? entry.sendAttempts.filter(isRecord).map((attempt) => ({
              attemptDate:
                typeof attempt.attemptDate === "number" ? attempt.attemptDate : undefined,
              sendAttemptResult:
                typeof attempt.sendAttemptResult === "string"
                  ? attempt.sendAttemptResult
                  : undefined,
            }))
          : [];
        notificationHistory.push({ signedPayload: entry.signedPayload, sendAttempts });
      }

      return {
        paginationToken:
          typeof body.paginationToken === "string" && body.paginationToken.length > 0
            ? body.paginationToken
            : null,
        hasMore: body.hasMore === true,
        notificationHistory,
      };
    },
  };
}
