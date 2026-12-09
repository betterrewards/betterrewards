import { createGooglePlayClient, type GooglePlayCatalogClient } from "@betterrewards/google-play";
import type { Database } from "../../../db/index";
import { type GooglePlayEnv, readGooglePlayConfig } from "./config";

/**
 * The Play Developer API for the catalog import and the offer sync (the service account needs
 * Play Console: manage store presence, to write offers). Null until it is set.
 */
export async function googlePlayStoreClient(
  db: Database,
  env: GooglePlayEnv,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<GooglePlayCatalogClient | null> {
  const google = await readGooglePlayConfig(db, env);
  if (!google.packageName || !google.serviceAccount) return null;
  return createGooglePlayClient({
    packageName: google.packageName,
    serviceAccount: google.serviceAccount,
    fetch: options.fetch,
    now: options.now,
  });
}
