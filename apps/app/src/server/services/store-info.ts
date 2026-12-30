import type { Database } from "../db/index";
import { settings } from "../db/schema/index";
import { fetchAppStoreListing } from "../store-info/app-store";
import { storeProblem } from "../store-info/errors";
import type { AppStoreListing } from "../../lib/store-listings";
import { getAppLinkSettings } from "./app-links";

// The owner's app as the App Store lists it, for the app link page (iPhones and Android phones
// alike): read from its public App Store page when Mobile app links are saved, on "Refresh", and
// once a day, and kept in the database. Google Play has no public listing API.

export type StoreInfoDeps = {
  db: Database;
  fetch: typeof fetch;
  now: () => Date;
};

export async function getAppStoreListing(
  db: Pick<Database, "select">,
): Promise<AppStoreListing | null> {
  const [row] = await db.select({ listing: settings.appStoreListing }).from(settings);
  return row?.listing ?? null;
}

/** Reads the app's App Store listing (nothing without an App Store ID) and keeps it. */
export async function syncAppStoreListing(deps: StoreInfoDeps): Promise<AppStoreListing> {
  const { appStoreId } = await getAppLinkSettings(deps.db);
  const result: AppStoreListing = {
    listing: null,
    error: null,
    syncedAt: deps.now().toISOString(),
  };
  if (appStoreId) {
    try {
      result.listing = await fetchAppStoreListing(appStoreId, deps);
    } catch (error) {
      result.error = storeProblem(error);
    }
  }
  await deps.db
    .insert(settings)
    .values({ id: 1, appStoreListing: result })
    .onConflictDoUpdate({
      target: [settings.tenantId, settings.id],
      set: { appStoreListing: result },
    });
  return result;
}
