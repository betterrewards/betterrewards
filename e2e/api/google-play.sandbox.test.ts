import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  createGooglePlayClient,
  googlePlayMoneyToMinor,
  parseGooglePlayServiceAccountJson,
} from "../../plugins/billing/google-play/src/index";

// Real Google Play Developer API v3 regression test (https://androidpublisher.googleapis.com).
//
// Required env vars:
//   GOOGLE_PLAY_PACKAGE_NAME          - Android applicationId (e.g. com.example.app)
//   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON  - Google Cloud Service Account JSON string
//     (or GOOGLE_PLAY_SERVICE_ACCOUNT_FILE - path to local service-account.json)
//
// Optional env vars:
//   GOOGLE_PLAY_TEST_PURCHASE_TOKEN   - a real License Testing subscription purchaseToken to verify getSubscriptionV2()

describe("google play sandbox checks", () => {
  let client: ReturnType<typeof createGooglePlayClient>;
  let packageName: string;
  beforeAll(async () => {
    packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() ?? "";
    const saFile = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_FILE?.trim();
    const rawJson =
      process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim() ||
      (saFile ? fs.readFileSync(saFile, "utf8").trim() : "");

    if (!packageName || !rawJson) {
      throw new Error(
        "Set GOOGLE_PLAY_PACKAGE_NAME and GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (or GOOGLE_PLAY_SERVICE_ACCOUNT_FILE)",
      );
    }

    const serviceAccount = parseGooglePlayServiceAccountJson(rawJson);
    client = createGooglePlayClient({ packageName, serviceAccount });
  });
  it("verifies service account credentials", async () => {
    console.info(
      `[gplay-e2e] 1. Verifying Service Account OAuth2 & Play Console permissions for ${packageName}...`,
    );
    const auth = await client.verifyCredentials();
    expect(auth.authenticated).toBe(true);
    console.info(`[gplay-e2e]    Authenticated for ${auth.packageName}`);
  });
  it("lists voided purchases", async () => {
    console.info(
      "[gplay-e2e] 2. Polling purchases.voidedpurchases.list?type=1 (subscriptions + one-time)...",
    );
    const voided = await client.listVoidedPurchases?.({ type: 1, maxResults: 5 });
    expect(voided?.voidedPurchases, "Expected voidedPurchases array").toBeInstanceOf(Array);
    console.info(
      `[gplay-e2e]    Received ${voided?.voidedPurchases.length ?? 0} voided purchase(s)`,
    );
  });
  it.skipIf(!process.env.GOOGLE_PLAY_TEST_PURCHASE_TOKEN?.trim())(
    "fetches a test subscription when one is configured",
    async () => {
      const testToken = process.env.GOOGLE_PLAY_TEST_PURCHASE_TOKEN?.trim() ?? "";
      console.info("[gplay-e2e] 3. Fetching test subscription via Subscriptions v2 API...");
      const sub = await client.getSubscriptionV2(testToken);
      expect(sub.latestOrderId, "Expected latestOrderId").toBeTruthy();
      const firstItem = sub.lineItems[0];
      const minor = firstItem?.recurringPrice
        ? googlePlayMoneyToMinor(firstItem.recurringPrice)
        : 0;
      console.info(
        `[gplay-e2e]    Verified order=${sub.latestOrderId} state=${sub.subscriptionState} isTest=${sub.isTestPurchase} minor=${minor}`,
      );
    },
  );
});
