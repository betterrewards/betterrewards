import { timingSafeEqual } from "node:crypto";

export type GooglePlaySubscriptionNotification = {
  version?: string;
  notificationType: number;
  purchaseToken: string;
  subscriptionId?: string;
};

export type GooglePlayOneTimeProductNotification = {
  version?: string;
  notificationType: number;
  purchaseToken: string;
  sku: string;
};

export type GooglePlayVoidedPurchaseNotification = {
  purchaseToken: string;
  orderId: string;
  productType?: number;
  refundType?: number;
};

export type GooglePlayTestNotification = {
  version?: string;
};

export type GooglePlayDeveloperNotification = {
  version?: string;
  packageName: string;
  eventTimeMillis?: string;
  subscriptionNotification?: GooglePlaySubscriptionNotification;
  oneTimeProductNotification?: GooglePlayOneTimeProductNotification;
  voidedPurchaseNotification?: GooglePlayVoidedPurchaseNotification;
  testNotification?: GooglePlayTestNotification;
};

export type ParsedGooglePlayRtdn = {
  messageId: string;
  publishTime: string | null;
  subscription: string | null;
  notification: GooglePlayDeveloperNotification;
};

export class GooglePlayRtdnError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "GooglePlayRtdnError";
    this.code = code;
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

function constantTimeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a shared Pub/Sub push verification token carried in `?token=...`,
 * `Authorization: Bearer <token>`, or `x-goog-channel-token`.
 */
export function verifyGooglePlayWebhookToken(request: Request, expectedToken: string): boolean {
  const expected = expectedToken.trim();
  if (!expected) return false;

  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim();
  if (queryToken && constantTimeMatch(queryToken, expected)) return true;

  const auth = request.headers.get("authorization")?.trim();
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const bearer = auth.slice(7).trim();
    if (bearer && constantTimeMatch(bearer, expected)) return true;
  }

  const headerToken = request.headers.get("x-goog-channel-token")?.trim();
  if (headerToken && constantTimeMatch(headerToken, expected)) return true;

  return false;
}

/**
 * Parses a Google Cloud Pub/Sub HTTP push envelope containing a base64-encoded
 * Google Play Real-Time Developer Notification (RTDN) payload.
 */
export function parseGooglePlayPubSubEnvelope(
  rawBody: string,
  options: { expectedPackageName?: string } = {},
): ParsedGooglePlayRtdn {
  let envelope: unknown;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    throw new GooglePlayRtdnError("invalid_json", "Expected JSON Pub/Sub push envelope");
  }
  if (!isRecord(envelope) || !isRecord(envelope.message)) {
    throw new GooglePlayRtdnError("invalid_envelope", "Missing Pub/Sub message object");
  }

  const message = envelope.message;
  const messageId = asString(message.messageId);
  const dataB64 = asString(message.data);
  if (!messageId || !dataB64) {
    throw new GooglePlayRtdnError(
      "missing_message_fields",
      "Pub/Sub message requires messageId and data",
    );
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(dataB64, "base64").toString("utf8"));
  } catch {
    throw new GooglePlayRtdnError("invalid_notification_data", "Failed to decode base64 RTDN JSON");
  }
  if (!isRecord(decoded)) {
    throw new GooglePlayRtdnError(
      "invalid_notification_shape",
      "Decoded RTDN payload must be an object",
    );
  }

  const packageName = asString(decoded.packageName);
  if (!packageName) {
    throw new GooglePlayRtdnError("missing_package_name", "RTDN payload is missing packageName");
  }
  if (options.expectedPackageName && packageName !== options.expectedPackageName) {
    throw new GooglePlayRtdnError(
      "package_name_mismatch",
      `RTDN packageName ${packageName} does not match expected ${options.expectedPackageName}`,
    );
  }

  const rawSub = isRecord(decoded.subscriptionNotification)
    ? decoded.subscriptionNotification
    : undefined;
  const rawOneTime = isRecord(decoded.oneTimeProductNotification)
    ? decoded.oneTimeProductNotification
    : undefined;
  const rawVoided = isRecord(decoded.voidedPurchaseNotification)
    ? decoded.voidedPurchaseNotification
    : undefined;
  const rawTest = isRecord(decoded.testNotification) ? decoded.testNotification : undefined;

  const subType = rawSub ? asNumber(rawSub.notificationType) : undefined;
  const subToken = rawSub ? asString(rawSub.purchaseToken) : undefined;
  const subscriptionNotification: GooglePlaySubscriptionNotification | undefined =
    rawSub && subType !== undefined && subToken
      ? {
          version: asString(rawSub.version),
          notificationType: subType,
          purchaseToken: subToken,
          subscriptionId: asString(rawSub.subscriptionId),
        }
      : undefined;

  const oneTimeType = rawOneTime ? asNumber(rawOneTime.notificationType) : undefined;
  const oneTimeToken = rawOneTime ? asString(rawOneTime.purchaseToken) : undefined;
  const oneTimeSku = rawOneTime ? asString(rawOneTime.sku) : undefined;
  const oneTimeProductNotification: GooglePlayOneTimeProductNotification | undefined =
    rawOneTime && oneTimeType !== undefined && oneTimeToken && oneTimeSku
      ? {
          version: asString(rawOneTime.version),
          notificationType: oneTimeType,
          purchaseToken: oneTimeToken,
          sku: oneTimeSku,
        }
      : undefined;

  const voidedToken = rawVoided ? asString(rawVoided.purchaseToken) : undefined;
  const voidedOrderId = rawVoided ? asString(rawVoided.orderId) : undefined;
  const voidedPurchaseNotification: GooglePlayVoidedPurchaseNotification | undefined =
    rawVoided && voidedToken && voidedOrderId
      ? {
          purchaseToken: voidedToken,
          orderId: voidedOrderId,
          productType: asNumber(rawVoided.productType),
          refundType: asNumber(rawVoided.refundType),
        }
      : undefined;

  const testNotification: GooglePlayTestNotification | undefined = rawTest
    ? { version: asString(rawTest.version) }
    : undefined;

  return {
    messageId,
    publishTime: asString(message.publishTime) ?? null,
    subscription: asString(envelope.subscription) ?? null,
    notification: {
      version: asString(decoded.version),
      packageName,
      eventTimeMillis: asString(decoded.eventTimeMillis),
      subscriptionNotification,
      oneTimeProductNotification,
      voidedPurchaseNotification,
      testNotification,
    },
  };
}
