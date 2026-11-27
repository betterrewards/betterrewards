import assert from "node:assert/strict";
import fs from "node:fs";
import {
  AppleAppStoreApiError,
  createAppleAppStoreClient,
  verifyAppleNotificationV2,
  verifyAppleTransactionJws,
} from "../../plugins/billing/apple-iap/src/index";

// Real Apple App Store Server API Sandbox regression test
// (https://api.storekit-sandbox.itunes.apple.com).
//
// Required env vars:
//   APPLE_IAP_KEY_ID          - 10-char In-App Purchase Key ID
//   APPLE_IAP_ISSUER_ID       - App Store Connect Issuer ID (UUID)
//   APPLE_IAP_BUNDLE_ID       - iOS App Bundle ID (e.g. com.example.app)
//   APPLE_IAP_PRIVATE_KEY     - PEM contents of .p8 key (supports literal \n)
//     (or APPLE_IAP_PRIVATE_KEY_FILE - path to local .p8 file)
//
// Optional env vars:
//   APPLE_IAP_EXPECT_SERVER_URL=1  - fail if Sandbox Server URL is not configured yet (4040007)
//   APPLE_IAP_TEST_TRANSACTION_ID  - a real Sandbox transactionId to verify getTransactionInfo()

async function main() {
  const keyId = process.env.APPLE_IAP_KEY_ID?.trim();
  const issuerId = process.env.APPLE_IAP_ISSUER_ID?.trim();
  const bundleId = process.env.APPLE_IAP_BUNDLE_ID?.trim();
  const privateKeyFile = process.env.APPLE_IAP_PRIVATE_KEY_FILE?.trim();
  const privateKeyPem =
    process.env.APPLE_IAP_PRIVATE_KEY?.trim() ||
    (privateKeyFile ? fs.readFileSync(privateKeyFile, "utf8").trim() : "");

  if (!keyId || !issuerId || !bundleId || !privateKeyPem) {
    throw new Error(
      "Set APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, APPLE_IAP_BUNDLE_ID, and APPLE_IAP_PRIVATE_KEY (or APPLE_IAP_PRIVATE_KEY_FILE)",
    );
  }

  const client = createAppleAppStoreClient({
    keyId,
    issuerId,
    bundleId,
    privateKeyPem,
    environment: "Sandbox",
  });

  console.info(`[apple-e2e] 1. Verifying ES256 JWT credentials against ${client.baseUrl}...`);
  const auth = await client.verifyCredentials();
  assert.equal(auth.authenticated, true);
  assert.equal(auth.bundleId, bundleId);
  console.info(`[apple-e2e]    Authenticated for ${auth.bundleId} (${auth.environment})`);

  console.info("[apple-e2e] 2. Requesting Apple Sandbox TEST Server Notification V2...");
  const expectServerUrl = process.env.APPLE_IAP_EXPECT_SERVER_URL === "1";
  try {
    const { testNotificationToken } = await client.requestTestNotification();
    assert.ok(testNotificationToken, "Expected testNotificationToken");
    console.info(`[apple-e2e]    Triggered TEST notification (token=${testNotificationToken})`);

    // Poll briefly so Apple signs and attempts delivery of the real TEST JWS.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const status = await client.getTestNotificationStatus(testNotificationToken);
    console.info(`[apple-e2e]    Delivery attempts: ${JSON.stringify(status.sendAttempts ?? [])}`);
    if (status.signedPayload) {
      const verified = verifyAppleNotificationV2(status.signedPayload, {
        expectedBundleId: bundleId,
        expectedEnvironment: "Sandbox",
      });
      assert.equal(verified.notification.notificationType, "TEST");
      console.info(
        `[apple-e2e]    Verified real Apple Root CA x5c JWS! notificationUUID=${verified.notification.notificationUUID}`,
      );
    }
  } catch (error) {
    if (error instanceof AppleAppStoreApiError && error.errorCode === 4040007 && !expectServerUrl) {
      console.info(
        "[apple-e2e]    Sandbox Server Notification URL is not configured in App Store Connect yet (4040007) — skipping TEST delivery check.",
      );
    } else {
      throw error;
    }
  }

  const txId = process.env.APPLE_IAP_TEST_TRANSACTION_ID?.trim();
  if (txId) {
    console.info(`[apple-e2e] 3. Fetching and verifying sandbox transaction ${txId}...`);
    const { signedTransactionInfo } = await client.getTransactionInfo(txId);
    const tx = verifyAppleTransactionJws(signedTransactionInfo);
    assert.equal(tx.transactionId, txId);
    assert.equal(tx.bundleId, bundleId);
    console.info(
      `[apple-e2e]    Verified transaction ${tx.transactionId} product=${tx.productId} price=${tx.price ?? 0} ${tx.currency ?? ""}`,
    );
  }

  console.info("[apple-e2e] All Apple Sandbox checks passed!");
}

main().catch((error) => {
  console.error("[apple-e2e] FAILED:", error);
  process.exit(1);
});
