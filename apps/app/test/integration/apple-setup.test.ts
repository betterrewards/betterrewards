import { generateKeyPairSync } from "node:crypto";
import type { AppStoreConnectClient, AppStoreNotificationUrls } from "@betterrewards/apple-iap";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { billingProviderConfigs } from "~/server/db/schema/index";
import {
  type AppleIapEnv,
  getAppleIapPublicView,
  readAppleIapConfig,
  saveAppleIapConfig,
} from "~/server/billing/providers/apple-iap/config";
import {
  checkAppleNotificationUrls,
  listAppleApps,
} from "~/server/billing/providers/apple-iap/setup";
import type { Database } from "~/server/db/index";
import { createTestDatabase } from "../helpers/test-db";
import { seedUser } from "../helpers/factories";

const ENV: AppleIapEnv = {
  AUTH_SECRET: "a".repeat(32),
  PREVIOUS_AUTH_SECRET: undefined,
  APPLE_IAP_KEY_ID: undefined,
  APPLE_IAP_ISSUER_ID: undefined,
  APPLE_IAP_BUNDLE_ID: undefined,
  APPLE_IAP_PRIVATE_KEY: undefined,
  APPLE_IAP_MODE: undefined,
};

const pem = () =>
  generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();

/** Saves the team key (each dependent test saves its own; order must not matter). */
async function saveTeamKey(db: Database) {
  const teamKey = pem();
  await saveAppleIapConfig(db, ENV, {
    enabled: true,
    mode: "sandbox",
    bundleId: "com.example.app",
    issuerId: "issuer-uuid",
    keyId: "TEAMKEY123",
    privateKeyPem: teamKey,
    actorUserId: "usr_o",
  });
  return teamKey;
}

/** App Store Connect with one app and its notification URLs. */
function fakeConnect(urls: AppStoreNotificationUrls) {
  const client: AppStoreConnectClient = {
    listApps: async () => [
      { id: "app_2", bundleId: "com.example.zeta", name: "Zeta" },
      { id: "app_1", bundleId: "com.example.app", name: "Example" },
    ],
    findAppId: async (bundleId) => (bundleId === "com.example.app" ? "app_1" : null),
    getNotificationUrls: async () => urls,
    listSubscriptions: async () => [],
    listCurrentPrices: async () => [],
    listPricePoints: async () => [],
    listIntroductoryOffers: async () => [],
    createIntroductoryOffer: async () => ({ id: "x" }),
    deleteIntroductoryOffer: async () => {},
  };
  return { client };
}

const NONE: AppStoreNotificationUrls = {
  production: null,
  productionVersion: null,
  sandbox: null,
  sandboxVersion: null,
};

describe("connecting the App Store with one Team key", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db, { id: "usr_o" });
  });

  afterAll(async () => {
    await drop?.();
  });

  // A saved key from another test must not satisfy the missing-credentials case.
  beforeEach(async () => {
    await db.delete(billingProviderConfigs).where(eq(billingProviderConfigs.provider, "apple_iap"));
  });

  it("asks for a bundle id, an Issuer ID and the key", async () => {
    await expect(
      saveAppleIapConfig(db, ENV, {
        enabled: true,
        mode: "sandbox",
        bundleId: "com.example.app",
        issuerId: "issuer-uuid",
        keyId: "TEAMKEY123",
        actorUserId: "usr_o",
      }),
    ).rejects.toMatchObject({ code: "missing_apple_credentials" });
  });

  it("keeps one App Store Connect API key, from the database or the environment", async () => {
    const teamKey = pem();
    await saveAppleIapConfig(db, ENV, {
      enabled: true,
      mode: "sandbox",
      bundleId: "com.example.app",
      issuerId: "issuer-uuid",
      keyId: "TEAMKEY123",
      privateKeyPem: teamKey,
      actorUserId: "usr_o",
    });
    const cfg = await readAppleIapConfig(db, ENV);
    expect(cfg).toMatchObject({ enabled: true, source: "database" });
    expect(cfg.key).toEqual({
      keyId: "TEAMKEY123",
      issuerId: "issuer-uuid",
      privateKeyPem: teamKey.trim(),
    });
    const view = await getAppleIapPublicView(db, ENV, "https://rewards.example.com");
    expect(view).toMatchObject({ keyId: "TEAMKEY123", hasPrivateKey: true });
    expect(JSON.stringify(view)).not.toContain("PRIVATE KEY");

    const envOnly: AppleIapEnv = {
      ...ENV,
      APPLE_IAP_BUNDLE_ID: "com.example.app",
      APPLE_IAP_ISSUER_ID: "issuer-uuid",
      APPLE_IAP_KEY_ID: "TEAMKEY123",
      APPLE_IAP_PRIVATE_KEY: teamKey,
    };
    expect(await readAppleIapConfig(db, envOnly)).toMatchObject({
      enabled: true,
      source: "environment",
      key: { keyId: "TEAMKEY123", issuerId: "issuer-uuid" },
    });
  });

  it("lists the apps the key can see, by name", async () => {
    await saveTeamKey(db);
    const { client } = fakeConnect(NONE);
    expect((await listAppleApps(db, ENV, { client })).map((app) => app.bundleId)).toEqual([
      "com.example.app",
      "com.example.zeta",
    ]);
  });

  it("reads the app's notification URLs and says which environments have none", async () => {
    await saveTeamKey(db);
    const owned = fakeConnect({
      ...NONE,
      production: "https://api.example.com/apple",
      productionVersion: "V2",
    });
    expect(
      await checkAppleNotificationUrls(db, ENV, "https://rewards.example.com", {
        client: owned.client,
      }),
    ).toEqual({
      webhookUrl: "https://rewards.example.com/api/webhooks/billing/apple_iap",
      current: { ...NONE, production: "https://api.example.com/apple", productionVersion: "V2" },
      missing: ["sandbox"],
    });
    const none = fakeConnect(NONE);
    expect(
      (
        await checkAppleNotificationUrls(db, ENV, "https://rewards.example.com", {
          client: none.client,
        })
      )?.missing,
    ).toEqual(["production", "sandbox"]);
  });
});
