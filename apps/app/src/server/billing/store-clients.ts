import type { Database } from "../db/index";
import { type AppleIapEnv, readAppleIapConfig } from "./providers/apple-iap/config";
import { type AppleStoreClient, appleStoreClient } from "./providers/apple-iap/store-client";
import { type GooglePlayEnv, readGooglePlayConfig } from "./providers/google-play/config";
import { googlePlayStoreClient } from "./providers/google-play/store-client";
import type { GooglePlayCatalogClient } from "@betterrewards/google-play";

/**
 * The store APIs the catalog import and the offer sync use (an App Store and Google Play
 * feature: both mirror a program's discount into their own kind of offer); null where not
 * connected. Each store builds its own client in its provider folder.
 */
export type StoreClients = {
  /** Needs the App Store Connect API key and the app's bundle id. */
  apple: AppleStoreClient | null;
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
    appleStoreClient(db, env, options),
    googlePlayStoreClient(db, env, options),
  ]);
  return { apple, google };
}

/**
 * The app's identifiers as the stores' connections know them, to suggest on the app link page.
 * A store connection that cannot be read is skipped.
 */
export async function storeAppIdentifiers(
  db: Database,
  env: StoreClientsEnv,
): Promise<{ iosBundleId: string | null; androidPackageName: string | null }> {
  const [apple, google] = await Promise.all([
    readAppleIapConfig(db, env).catch(() => null),
    readGooglePlayConfig(db, env).catch(() => null),
  ]);
  return { iosBundleId: apple?.bundleId ?? null, androidPackageName: google?.packageName ?? null };
}

/** Which stores the catalog import and the offer sync can reach. */
export async function storeConnections(
  db: Database,
  env: StoreClientsEnv,
): Promise<{ apple: boolean; google: boolean }> {
  const clients = await resolveStoreClients(db, env);
  return { apple: clients.apple !== null, google: clients.google !== null };
}
