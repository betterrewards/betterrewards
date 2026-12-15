import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  AppleAppStoreApiError,
  classifyAppleTransaction,
  createAppleAppStoreClient,
  verifyAppleNotificationV2,
  verifyAppleTransactionJws,
} from "../../plugins/billing/app-store/src/index";

// Real Apple App Store Server API Sandbox regression test
// (https://api.storekit-sandbox.itunes.apple.com).
//
// Required env vars:
//   APP_STORE_KEY_ID          - 10-char Key ID of the App Store Connect API (Team) key
//   APP_STORE_ISSUER_ID       - App Store Connect Issuer ID (UUID)
//   APP_STORE_BUNDLE_ID       - iOS App Bundle ID (e.g. com.example.app)
//   APP_STORE_PRIVATE_KEY     - PEM contents of .p8 key (supports literal \n)
//     (or APP_STORE_PRIVATE_KEY_FILE - path to local .p8 file)
//
// Optional env vars:
//   APP_STORE_TEST_TRANSACTION_ID  - a real Sandbox transactionId to verify getTransactionInfo()

describe("apple sandbox checks", () => {
  let client: ReturnType<typeof createAppleAppStoreClient>;
  let bundleId: string;
  beforeAll(async () => {
    const keyId = process.env.APP_STORE_KEY_ID?.trim();
    const issuerId = process.env.APP_STORE_ISSUER_ID?.trim();
    bundleId = process.env.APP_STORE_BUNDLE_ID?.trim() ?? "";
    const privateKeyFile = process.env.APP_STORE_PRIVATE_KEY_FILE?.trim();
    const privateKeyPem =
      process.env.APP_STORE_PRIVATE_KEY?.trim() ||
      (privateKeyFile ? fs.readFileSync(privateKeyFile, "utf8").trim() : "");

    if (!keyId || !issuerId || !bundleId || !privateKeyPem) {
      throw new Error(
        "Set APP_STORE_KEY_ID, APP_STORE_ISSUER_ID, APP_STORE_BUNDLE_ID, and APP_STORE_PRIVATE_KEY (or APP_STORE_PRIVATE_KEY_FILE)",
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
  it("verifies App Store Connect credentials", async () => {
    console.info(`[apple-e2e] 1. Verifying ES256 JWT credentials against ${client.baseUrl}...`);
    const auth = await client.verifyCredentials();
    expect(auth.authenticated).toBe(true);
    expect(auth.bundleId).toBe(bundleId);
    console.info(`[apple-e2e]    Authenticated for ${auth.bundleId} (${auth.environment})`);
  });
  it("reads notification history and verifies JWS payloads", async () => {
    console.info(
      "[apple-e2e] 2. Querying Apple Sandbox Get Notification History (last 7 days, non-intrusive)...",
    );
    const nowMs = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    // Apple keeps no history until a Sandbox Server Notification URL is set (4040007): that
    // is the account's setup, not a failure of the client.
    const history = await client
      .getNotificationHistory({ startDate: nowMs - sevenDaysMs, endDate: nowMs })
      .catch((error: unknown) => {
        if (error instanceof AppleAppStoreApiError && error.errorCode === 4040007) return null;
        throw error;
      });
    console.info(
      history
        ? `[apple-e2e]    Notification History returned ${history.notificationHistory.length} items (hasMore=${history.hasMore})`
        : "[apple-e2e]    Sandbox Server Notification URL is not configured in App Store Connect yet (4040007).",
    );
    // Every signed payload Apple returns verifies against the real Apple Root CA.
    const verified = (history?.notificationHistory ?? []).slice(0, 5).map((item) =>
      verifyAppleNotificationV2(item.signedPayload, {
        expectedBundleId: bundleId,
        expectedEnvironment: "Sandbox",
      }),
    );
    for (const { notification } of verified) {
      console.info(
        `[apple-e2e]    Verified real Apple Root CA JWS: type=${notification.notificationType} uuid=${notification.notificationUUID}`,
      );
    }
    expect(verified.every(({ notification }) => notification.notificationUUID)).toBe(true);
  });
  it.skipIf(!process.env.APP_STORE_TEST_TRANSACTION_ID?.trim())(
    "verifies a sandbox transaction when one is configured",
    async () => {
      const txId = process.env.APP_STORE_TEST_TRANSACTION_ID?.trim() ?? "";
      console.info(`[apple-e2e] 3. Fetching and verifying sandbox transaction ${txId}...`);
      const { signedTransactionInfo } = await client.getTransactionInfo(txId);
      const tx = verifyAppleTransactionJws(signedTransactionInfo);
      expect(tx.transactionId).toBe(txId);
      expect(tx.bundleId).toBe(bundleId);
      console.info(
        `[apple-e2e]    Verified transaction ${tx.transactionId} action=${classifyAppleTransaction(tx)} product=${tx.productId} price=${tx.price ?? 0} ${tx.currency ?? ""}`,
      );
    },
  );
});
