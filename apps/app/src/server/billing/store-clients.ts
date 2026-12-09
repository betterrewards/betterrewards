import { type AppStoreConnectClient, createAppStoreConnectClient } from "@betterrewards/apple-iap";
import { createGooglePlayClient, type GooglePlayCatalogClient } from "@betterrewards/google-play";
import type { Database } from "../db/index";
import { type AppleIapEnv, readAppleIapConfig } from "./providers/apple-iap/config";
import { type GooglePlayEnv, readGooglePlayConfig } from "./providers/google-play/config";

/** The store APIs the catalog import and the offer sync use; null where not connected. */
export type StoreClients = {
  /** Needs the App Store Connect API key and the app's bundle id. */
  apple: { client: AppStoreConnectClient; bundleId: string } | null;
  /** The Play service account (Play Console: manage store presence, to write offers). */
  google: GooglePlayCatalogClient | null;
};

export type StoreClientsEnv = AppleIapEnv & GooglePlayEnv;

export async function resolveStoreClients(
  db: Database,
  env: StoreClientsEnv,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<StoreClients> {
  const [apple, google] = await Promise.all([
    readAppleIapConfig(db, env),
    readGooglePlayConfig(db, env),
  ]);
  return {
    apple:
      apple.key && apple.bundleId
        ? {
            bundleId: apple.bundleId,
            client: createAppStoreConnectClient({
              ...apple.key,
              fetch: options.fetch,
              now: options.now,
            }),
          }
        : null,
    google:
      google.packageName && google.serviceAccount
        ? createGooglePlayClient({
            packageName: google.packageName,
            serviceAccount: google.serviceAccount,
            fetch: options.fetch,
            now: options.now,
          })
        : null,
  };
}

const mode = (value: string | undefined) =>
  value === "live" || value === "sandbox" ? value : undefined;
const read = (name: string) => process.env[name] || undefined;

/** Store env vars from process.env, for the worker (the app reads them through getEnv). */
export function storeClientsEnvFromProcess(authSecret: string): StoreClientsEnv {
  return {
    AUTH_SECRET: authSecret,
    PREVIOUS_AUTH_SECRET: read("PREVIOUS_AUTH_SECRET"),
    APPLE_IAP_KEY_ID: read("APPLE_IAP_KEY_ID"),
    APPLE_IAP_ISSUER_ID: read("APPLE_IAP_ISSUER_ID"),
    APPLE_IAP_BUNDLE_ID: read("APPLE_IAP_BUNDLE_ID"),
    APPLE_IAP_PRIVATE_KEY: read("APPLE_IAP_PRIVATE_KEY"),
    APPLE_IAP_MODE: mode(read("APPLE_IAP_MODE")),
    GOOGLE_PLAY_PACKAGE_NAME: read("GOOGLE_PLAY_PACKAGE_NAME"),
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: read("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"),
    GOOGLE_PLAY_WEBHOOK_TOKEN: read("GOOGLE_PLAY_WEBHOOK_TOKEN"),
    GOOGLE_PLAY_MODE: mode(read("GOOGLE_PLAY_MODE")),
  };
}
