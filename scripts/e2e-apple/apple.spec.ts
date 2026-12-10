import assert from "node:assert/strict";
import fs from "node:fs";
import {
  AppleAppStoreApiError,
  classifyAppleTransaction,
  createAppleAppStoreClient,
  verifyAppleNotificationV2,
  verifyAppleTransactionJws,
} from "../../plugins/billing/apple-iap/src/index";

// Real Apple App Store Server API Sandbox regression test
// (https://api.storekit-sandbox.itunes.apple.com).
//
// Required env vars:
//   APPLE_IAP_KEY_ID          - 10-char Key ID of the App Store Connect API (Team) key
//   APPLE_IAP_ISSUER_ID       - App Store Connect Issuer ID (UUID)
//   APPLE_IAP_BUNDLE_ID       - iOS App Bundle ID (e.g. com.example.app)
//   APPLE_IAP_PRIVATE_KEY     - PEM contents of .p8 key (supports literal \n)
//     (or APPLE_IAP_PRIVATE_KEY_FILE - path to local .p8 file)
//
// Optional env vars:
//   APPLE_IAP_TEST_TRANSACTION_ID  - a real Sandbox transactionId to verify getTransactionInfo()

import { test } from "@playwright/test";

test.describe.serial("apple sandbox checks", () => {
  let client: ReturnType<typeof createAppleAppStoreClient>;
  let bundleId: string;
  test.beforeAll(async () => {
    const keyId = process.env.APPLE_IAP_KEY_ID?.trim();
    const issuerId = process.env.APPLE_IAP_ISSUER_ID?.trim();
    bundleId = process.env.APPLE_IAP_BUNDLE_ID?.trim() ?? "";
    const privateKeyFile = process.env.APPLE_IAP_PRIVATE_KEY_FILE?.trim();
    const privateKeyPem =
      process.env.APPLE_IAP_PRIVATE_KEY?.trim() ||
      (privateKeyFile ? fs.readFileSync(privateKeyFile, "utf8").trim() : "");

    if (!keyId || !issuerId || !bundleId || !privateKeyPem) {
      throw new Error(
        "Set APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, APPLE_IAP_BUNDLE_ID, and APPLE_IAP_PRIVATE_KEY (or APPLE_IAP_PRIVATE_KEY_FILE)",
      );
    }

    client = createAppleAppStoreClient({
      keyId,
      issuerId,
      bundleId,
      privateKeyPem,
      environment: "Sandbox",
    });
  });
  test("verifies App Store Connect credentials", async () => {
    console.info(`[apple-e2e] 1. Verifying ES256 JWT credentials against ${client.baseUrl}...`);
    const auth = await client.verifyCredentials();
    assert.equal(auth.authenticated, true);
    assert.equal(auth.bundleId, bundleId);
    console.info(`[apple-e2e]    Authenticated for ${auth.bundleId} (${auth.environment})`);
  });
  test("reads notification history and verifies JWS payloads", async () => {
    console.info(
      "[apple-e2e] 2. Querying Apple Sandbox Get Notification History (last 7 days, non-intrusive)...",
    );
    const nowMs = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    try {
      const history = await client.getNotificationHistory({
        startDate: nowMs - sevenDaysMs,
        endDate: nowMs,
      });
      console.info(
        `[apple-e2e]    Notification History returned ${history.notificationHistory.length} items (hasMore=${history.hasMore})`,
      );
      for (const item of history.notificationHistory.slice(0, 5)) {
        const verified = verifyAppleNotificationV2(item.signedPayload, {
          expectedBundleId: bundleId,
          expectedEnvironment: "Sandbox",
        });
        console.info(
          `[apple-e2e]    Verified real Apple Root CA JWS: type=${verified.notification.notificationType} uuid=${verified.notification.notificationUUID}`,
        );
      }
    } catch (error) {
      if (error instanceof AppleAppStoreApiError && error.errorCode === 4040007) {
        console.info(
          "[apple-e2e]    Sandbox Server Notification URL is not configured in App Store Connect yet (4040007).",
        );
      } else {
        throw error;
      }
    }
  });
  test("verifies a sandbox transaction when one is configured", async () => {
    test.skip(!process.env.APPLE_IAP_TEST_TRANSACTION_ID?.trim(), "no test transaction configured");
    const txId = process.env.APPLE_IAP_TEST_TRANSACTION_ID?.trim();
    if (txId) {
      console.info(`[apple-e2e] 3. Fetching and verifying sandbox transaction ${txId}...`);
      const { signedTransactionInfo } = await client.getTransactionInfo(txId);
      const tx = verifyAppleTransactionJws(signedTransactionInfo);
      assert.equal(tx.transactionId, txId);
      assert.equal(tx.bundleId, bundleId);
      console.info(
        `[apple-e2e]    Verified transaction ${tx.transactionId} action=${classifyAppleTransaction(tx)} product=${tx.productId} price=${tx.price ?? 0} ${tx.currency ?? ""}`,
      );
    }
  });
});
