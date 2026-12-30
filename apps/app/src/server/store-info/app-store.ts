import type { StoreListing } from "../../lib/store-listings";
import { StoreInfoError } from "./errors";

// The App Store listing of the owner's app, from the public iTunes Search API (no credentials).

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const num = (value: unknown): number | null => {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
};
const records = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** Storefronts tried in order: the listing is the same app everywhere, in that store's language. */
const LOOKUP_COUNTRIES = ["us", "gb", "cn", "jp", "de"];

/** The App Store listing of an app by its numeric id. */
export async function fetchAppStoreListing(
  appStoreId: string,
  deps: { fetch: typeof fetch },
): Promise<StoreListing> {
  // Called on its own, not as `deps.fetch(…)`: Workers reject the global fetch with another `this`.
  const { fetch: request } = deps;
  for (const country of LOOKUP_COUNTRIES) {
    const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(appStoreId)}&country=${country}&entity=software`;
    const response = await request(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok)
      throw new StoreInfoError("lookup_failed", `App Store lookup ${response.status}`);
    const body: unknown = await response.json();
    const app = isRecord(body) ? records(body.results)[0] : undefined;
    if (!app) continue;
    const name = str(app.trackName);
    if (!name) continue;
    return {
      name,
      developer: str(app.sellerName) ?? str(app.artistName),
      category: str(app.primaryGenreName),
      iconUrl: str(app.artworkUrl512) ?? str(app.artworkUrl100),
      rating: num(app.averageUserRating),
      ratingCount: num(app.userRatingCount),
      screenshots: (Array.isArray(app.screenshotUrls) ? app.screenshotUrls : [])
        .map(str)
        .filter((shot): shot is string => shot !== null)
        .slice(0, 6),
    };
  }
  throw new StoreInfoError("app_not_found", `No App Store app with id ${appStoreId}`);
}
