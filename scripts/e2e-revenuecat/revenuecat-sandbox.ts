import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  classifyRevenueCatEvent,
  extractRevenueCatClickId,
  isRevenueCatSandboxEvent,
  parseRevenueCatWebhook,
  REVENUECAT_REFERRAL_ATTRIBUTE,
  revenueCatAmountToMinor,
  revenueCatPaymentKey,
} from "../../plugins/billing/revenuecat/src/index";

// Real RevenueCat Test Store API regression test (https://api.revenuecat.com/v1).
//
// Required env vars:
//   REVENUECAT_TEST_PUBLIC_API_KEY - RevenueCat Test Store Public API key (test_...)
//
// Optional env vars:
//   REVENUECAT_TEST_PRODUCT_ID     - Test Store product identifier (default: "monthly")

const RC_API_BASE = "https://api.revenuecat.com/v1";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

async function main() {
  const apiKey = process.env.REVENUECAT_TEST_PUBLIC_API_KEY?.trim();
  const productId = process.env.REVENUECAT_TEST_PRODUCT_ID?.trim() || "monthly";

  if (!apiKey) {
    throw new Error("Set REVENUECAT_TEST_PUBLIC_API_KEY (test_...)");
  }

  const runSuffix = randomBytes(6).toString("hex");
  const appUserId = `br_ci_${runSuffix}`;
  const clickId = `clk_${randomBytes(16).toString("hex")}`;
  const fetchToken = `test_ci_${runSuffix}`;

  const authHeaders = {
    Authorization: `Bearer ${apiKey}`,
    "X-Platform": "ios",
  };

  console.info(`[rc-e2e] 1. Creating RevenueCat Test Store subscriber (${appUserId})...`);
  const createRes = await fetch(`${RC_API_BASE}/subscribers/${encodeURIComponent(appUserId)}`, {
    headers: authHeaders,
  });
  assert.ok(
    createRes.status === 200 || createRes.status === 201,
    `Expected 200/201 creating subscriber, got ${createRes.status}`,
  );

  console.info(`[rc-e2e] 2. Syncing ${REVENUECAT_REFERRAL_ATTRIBUTE} subscriber attribute...`);
  const attrRes = await fetch(
    `${RC_API_BASE}/subscribers/${encodeURIComponent(appUserId)}/attributes`,
    {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        attributes: {
          [REVENUECAT_REFERRAL_ATTRIBUTE]: { value: clickId },
        },
      }),
    },
  );
  assert.equal(attrRes.status, 200, `Expected 200 setting attributes, got ${attrRes.status}`);

  console.info(`[rc-e2e] 3. Submitting Test Store purchase for product "${productId}"...`);
  const receiptRes = await fetch(`${RC_API_BASE}/receipts`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      app_user_id: appUserId,
      fetch_token: fetchToken,
      product_id: productId,
      price: 9.99,
      currency: "USD",
    }),
  });
  const receiptText = await receiptRes.text();
  assert.equal(
    receiptRes.status,
    200,
    `Expected 200 posting Test Store receipt, got ${receiptRes.status}: ${receiptText}`,
  );

  const root = asRecord(JSON.parse(receiptText));
  const subscriber = asRecord(root?.subscriber);
  const subscriptions = asRecord(subscriber?.subscriptions);
  const sub = asRecord(subscriptions?.[productId]);
  assert.ok(sub, `Expected subscription "${productId}" in RevenueCat response`);
  assert.equal(sub.store, "test_store");
  assert.equal(sub.is_sandbox, true);
  assert.equal(sub.store_transaction_id, fetchToken);
  const price = asRecord(sub.price);
  assert.equal(price?.amount, 9.99);
  assert.equal(price?.currency, "USD");

  console.info(
    `[rc-e2e] 4. Verifying @betterrewards/revenuecat parsing against live receipt fields...`,
  );
  const parsed = parseRevenueCatWebhook(
    JSON.stringify({
      api_version: "1.0",
      event: {
        id: `ci_evt_${runSuffix}`,
        type: "INITIAL_PURCHASE",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: appUserId,
        original_app_user_id: appUserId,
        product_id: productId,
        transaction_id: sub.store_transaction_id,
        original_transaction_id: sub.store_transaction_id,
        currency: price?.currency,
        price_in_purchased_currency: price?.amount,
        subscriber_attributes: {
          [REVENUECAT_REFERRAL_ATTRIBUTE]: { value: clickId },
        },
      },
    }),
  );
  assert.equal(classifyRevenueCatEvent(parsed.event), "earning");
  assert.equal(isRevenueCatSandboxEvent(parsed.event), true);
  assert.equal(extractRevenueCatClickId(parsed.event), clickId);
  assert.equal(revenueCatPaymentKey(parsed.event), `rc:${fetchToken}`);
  assert.equal(
    revenueCatAmountToMinor(
      parsed.event.price_in_purchased_currency ?? 0,
      parsed.event.currency ?? "usd",
    ),
    999,
  );

  console.info("[rc-e2e] All RevenueCat Test Store checks passed!");
}

main().catch((error) => {
  console.error("[rc-e2e] FAILED:", error);
  process.exit(1);
});
