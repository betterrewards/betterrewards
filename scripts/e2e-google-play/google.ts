import { createSign } from "node:crypto";

// Small Google API client for the Google Play end-to-end scripts: a service-account token with
// Play and Pub/Sub scopes, Play Developer API calls and Pub/Sub pull subscriptions. Callers log
// only what they choose; nothing here prints purchase tokens or account identifiers.

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
export const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

export type GoogleEnv = {
  packageName: string;
  clientEmail: string;
  privateKey: string;
  projectId: string;
};

export function readGoogleEnv(): GoogleEnv {
  const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() ?? "";
  const json: unknown = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON ?? "{}");
  const sa = isRecord(json) ? json : {};
  const env = {
    packageName,
    clientEmail: text(sa.client_email),
    privateKey: text(sa.private_key),
    projectId: text(sa.project_id),
  };
  if (!env.packageName || !env.clientEmail || !env.privateKey) {
    throw new Error("GOOGLE_PLAY_PACKAGE_NAME and GOOGLE_PLAY_SERVICE_ACCOUNT_JSON are required");
  }
  return env;
}

export type ApiResult = { status: number; json: Record<string, unknown>; message: string };

export async function createGoogleApi(env: GoogleEnv) {
  /** Google's access tokens last an hour: long runs get a new one before it expires. */
  let accessToken = "";
  let expiresAt = 0;
  async function token(): Promise<string> {
    if (accessToken && Date.now() < expiresAt - 5 * 60_000) return accessToken;
    const now = Math.floor(Date.now() / 1000);
    const input = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
      iss: env.clientEmail,
      scope:
        "https://www.googleapis.com/auth/androidpublisher https://www.googleapis.com/auth/pubsub",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })}`;
    const signature = createSign("RSA-SHA256").update(input).sign(env.privateKey, "base64url");
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${input}.${signature}`,
      }),
    });
    const tokenBody: unknown = await tokenResponse.json();
    const tokenJson = isRecord(tokenBody) ? tokenBody : {};
    accessToken = text(tokenJson.access_token);
    if (!accessToken) {
      throw new Error(`Google token: ${text(tokenJson.error_description) || tokenResponse.status}`);
    }
    expiresAt = Date.now() + Number(tokenJson.expires_in ?? 3600) * 1000;
    return accessToken;
  }
  await token();

  async function call(method: string, url: string, body?: object): Promise<ApiResult> {
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${await token()}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const raw = await response.text();
    let parsed: unknown = {};
    try {
      parsed = raw ? JSON.parse(raw) : {};
    } catch {}
    const json = isRecord(parsed) ? parsed : {};
    const error = isRecord(json.error) ? json.error : {};
    return { status: response.status, json, message: text(error.message) };
  }

  const play = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${env.packageName}`;
  const pubsub = "https://pubsub.googleapis.com/v1";
  return {
    call,
    play,
    /** Subscriptions v2 purchase; `null` when Google does not know the token. */
    async subscription(purchaseToken: string) {
      const result = await call(
        "GET",
        `${play}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
      );
      return result.status === 200 ? result.json : null;
    },
    seek: (subscription: string, time: Date) =>
      call("POST", `${pubsub}/${subscription}:seek`, { time: time.toISOString() }),
    async pull(subscription: string, maxMessages = 50) {
      const result = await call("POST", `${pubsub}/${subscription}:pull`, { maxMessages });
      if (result.status !== 200) {
        throw new Error(`Pub/Sub pull: ${result.status} ${result.message}`);
      }
      return records(result.json.receivedMessages).map((received) => {
        const message = isRecord(received.message) ? received.message : {};
        let data: unknown = null;
        try {
          data = JSON.parse(Buffer.from(text(message.data), "base64").toString("utf8"));
        } catch {}
        return {
          ackId: text(received.ackId),
          data: isRecord(data) ? data : {},
          /** The push envelope Pub/Sub would have sent, for forwarding to the instance. */
          envelope: { message, subscription },
        };
      });
    },
    ack: (subscription: string, ackIds: string[]) =>
      ackIds.length > 0
        ? call("POST", `${pubsub}/${subscription}:acknowledge`, { ackIds })
        : Promise.resolve(null),
  };
}

export type GoogleApi = Awaited<ReturnType<typeof createGoogleApi>>;

/** RTDN subscriptionNotification.notificationType names. */
export const SUBSCRIPTION_NOTIFICATIONS: Record<string, string> = {
  "1": "RECOVERED",
  "2": "RENEWED",
  "3": "CANCELED",
  "4": "PURCHASED",
  "5": "ON_HOLD",
  "6": "IN_GRACE_PERIOD",
  "7": "RESTARTED",
  "8": "PRICE_CHANGE_CONFIRMED",
  "9": "DEFERRED",
  "10": "PAUSED",
  "11": "PAUSE_SCHEDULE_CHANGED",
  "12": "REVOKED",
  "13": "EXPIRED",
  "20": "PENDING_PURCHASE_CANCELED",
};
