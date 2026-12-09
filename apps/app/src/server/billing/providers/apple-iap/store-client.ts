import { type AppStoreConnectClient, createAppStoreConnectClient } from "@betterrewards/apple-iap";
import type { Database } from "../../../db/index";
import { type AppleIapEnv, readAppleIapConfig } from "./config";

/** The App Store Connect API for the catalog import and the offer sync. */
export type AppleStoreClient = { client: AppStoreConnectClient; bundleId: string };

/** Null until the App Store Connect API key and the app's bundle id are set. */
export async function appleStoreClient(
  db: Database,
  env: AppleIapEnv,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<AppleStoreClient | null> {
  const apple = await readAppleIapConfig(db, env);
  if (!apple.key || !apple.bundleId) return null;
  return {
    bundleId: apple.bundleId,
    client: createAppStoreConnectClient({ ...apple.key, fetch: options.fetch, now: options.now }),
  };
}
