import type { TestAppleChain } from "../../../../plugins/billing/apple-iap/test/x509-helper";

/**
 * Event builders for the provider integration suites: each carries the fields a real
 * delivery has, with defaults, so a test only spells out what it varies (a revocation
 * date, a refund reason, an out-of-order timestamp). Times come from the caller's fixed
 * clock, never the wall clock.
 */

export type AppleTxOverrides = Partial<{
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  type: string;
  transactionReason: string;
  inAppOwnershipType: string;
  appAccountToken: string;
  price: number;
  currency: string;
  environment: string;
  purchaseDate: number;
  revocationDate: number;
  revocationReason: number;
  offerIdentifier: string;
  expiresDate: number;
}>;

export function appleTransaction(
  chain: TestAppleChain,
  bundleId: string,
  at: Date,
  overrides: AppleTxOverrides = {},
): string {
  return chain.signJws({
    bundleId,
    productId: `${bundleId}.pro.monthly`,
    type: "Auto-Renewable Subscription",
    transactionReason: "PURCHASE",
    inAppOwnershipType: "PURCHASED",
    price: 9990,
    currency: "USD",
    environment: "Sandbox",
    purchaseDate: at.getTime(),
    ...overrides,
  });
}

export function appleNotification(
  chain: TestAppleChain,
  bundleId: string,
  signedTransactionInfo: string,
  at: Date,
  overrides: {
    notificationType?: string;
    subtype?: string;
    notificationUUID?: string;
    signedRenewalInfo?: string;
  } = {},
): string {
  return chain.signJws({
    notificationType: "SUBSCRIBED",
    subtype: "INITIAL_BUY",
    version: "2.0",
    signedDate: at.getTime(),
    data: overrides.signedRenewalInfo
      ? { bundleId, environment: "Sandbox", signedRenewalInfo: overrides.signedRenewalInfo }
      : { bundleId, environment: "Sandbox", signedTransactionInfo },
    notificationUUID: overrides.notificationUUID,
    ...(overrides.notificationType ? { notificationType: overrides.notificationType } : {}),
    ...(overrides.subtype ? { subtype: overrides.subtype } : {}),
  });
}

export type RtdnOverrides = {
  subscriptionId?: string;
  purchaseToken?: string;
  linkedPurchaseToken?: string;
  notificationType?: number;
  orderId?: string;
};

export function rtdnRequest(
  packageName: string,
  messageId: string,
  at: Date,
  overrides: RtdnOverrides = {},
  token = "gplay_secret_token_123",
): Request {
  const payload: Record<string, unknown> = {
    packageName,
    eventTimeMillis: String(at.getTime()),
    subscriptionNotification: {
      notificationType: overrides.notificationType ?? 4,
      purchaseToken: overrides.purchaseToken ?? "gp_tok_1",
      subscriptionId: overrides.subscriptionId ?? "murmur_pro_monthly",
      ...(overrides.linkedPurchaseToken
        ? { linkedPurchaseToken: overrides.linkedPurchaseToken }
        : {}),
    },
  };
  if (overrides.orderId) {
    payload.voidedPurchaseNotification = {
      purchaseToken: overrides.purchaseToken ?? "gp_tok_1",
      orderId: overrides.orderId,
    };
    delete payload.subscriptionNotification;
  }
  return new Request(
    `https://rewards.example.com/api/webhooks/billing/google_play?token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          messageId,
          publishTime: at.toISOString(),
          data: Buffer.from(JSON.stringify(payload)).toString("base64"),
        },
        subscription: "projects/murmur/subscriptions/rtdn",
      }),
    },
  );
}

export function rtdnVoidedRequest(
  packageName: string,
  messageId: string,
  at: Date,
  overrides: { purchaseToken?: string; orderId?: string } = {},
): Request {
  return rtdnRequest(packageName, messageId, at, {
    ...overrides,
    orderId: overrides.orderId ?? "GPA.1111",
  });
}

export type RcEventOverrides = {
  id?: string;
  type?: string;
  environment?: string;
  store?: string;
  app_user_id?: string;
  original_app_user_id?: string;
  transaction_id?: string;
  original_transaction_id?: string;
  product_id?: string;
  currency?: string;
  price_in_purchased_currency?: number;
  purchased_at_ms?: number;
  subscriber_attributes?: Record<string, { value: string; updated_at_ms?: number }>;
  [key: string]: unknown;
};

export function revenueCatEvent(
  at: Date,
  overrides: RcEventOverrides = {},
  auth = `Bearer rc_wh_test_secret_123456`,
): Request {
  const event: Record<string, unknown> = {
    environment: "SANDBOX",
    store: "TEST_STORE",
    product_id: "murmur_pro_monthly",
    currency: "USD",
    price_in_purchased_currency: 9.99,
    purchased_at_ms: at.getTime(),
    ...overrides,
  };
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth) headers.authorization = auth;
  return new Request("https://rewards.example.com/api/webhooks/billing/revenuecat", {
    method: "POST",
    headers,
    body: JSON.stringify({ api_version: "1.0", event }),
  });
}
