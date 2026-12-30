import type { StoreListing } from "../../lib/store-listings";
import { StoreInfoError } from "./errors";

// The App Store listing of the owner's app, without credentials: from the app's public App Store
// page, or, where that cannot be read, from the public iTunes lookup. The page comes first because
// it shows what customers see: the lookup can give another, older set of screenshots, and answers
// many requests from Cloudflare Workers with 403.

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
const MAX_SCREENSHOTS = 6;

/** `<script …>…</script>` contents of a page whose opening tag matches, parsed as JSON. */
function jsonScripts(html: string, tag: RegExp): unknown[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].flatMap(
    ([, attributes, content]) => {
      if (!tag.test(attributes ?? "")) return [];
      try {
        const parsed: unknown = JSON.parse(content ?? "");
        return [parsed];
      } catch {
        return [];
      }
    },
  );
}

/** The value at a path of keys and indexes, or undefined where the path ends early. */
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((found, key) => {
    if (typeof key === "number") return Array.isArray(found) ? found[key] : undefined;
    return isRecord(found) ? found[key] : undefined;
  }, value);

/**
 * The listing on an App Store page: what the page tells search engines (schema.org), and the
 * iPhone screenshots from the data it is drawn with. Null when the page does not describe an app.
 */
export function listingFromPage(html: string): StoreListing | null {
  const app = jsonScripts(html, /application\/ld\+json/)
    .filter(isRecord)
    .find((entry) => entry["@type"] === "SoftwareApplication");
  const name = app && str(app.name);
  if (!name) return null;
  const [page] = jsonScripts(html, /serialized-server-data/);
  const shots = at(page, "data", 0, "data", "shelfMapping", "product_media_phone_", "items");
  return {
    name,
    developer: str(at(app, "author", "name")),
    category: str(at(app, "genre", 0)),
    // The page's picture is the icon on a wide canvas; the same address serves it square.
    iconUrl: str(app.image)?.replace(/\/\d+x\d+[a-z]+\.\w+$/, "/512x512bb.png") ?? null,
    rating: num(at(app, "aggregateRating", "ratingValue")),
    ratingCount: num(at(app, "aggregateRating", "reviewCount")),
    // Addresses are templates: …/{w}x{h}{c}.{f}
    screenshots: records(shots)
      .map((item) => str(at(item, "screenshot", "template")))
      .filter((template): template is string => template?.endsWith("/{w}x{h}{c}.{f}") ?? false)
      .map((template) => template.replace("{w}x{h}{c}.{f}", "400x800bb.jpg"))
      .slice(0, MAX_SCREENSHOTS),
  };
}

function listingFromLookup(body: unknown): StoreListing | null {
  const app = isRecord(body) ? records(body.results)[0] : undefined;
  const name = app && str(app.trackName);
  if (!name) return null;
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
      .slice(0, MAX_SCREENSHOTS),
  };
}

/** The App Store listing of an app by its numeric id. */
export async function fetchAppStoreListing(
  appStoreId: string,
  deps: { fetch: typeof fetch },
): Promise<StoreListing> {
  // Called on its own, not as `deps.fetch(…)`: Workers reject the global fetch with another `this`.
  const { fetch: request } = deps;
  const ask = (url: string) =>
    request(url, {
      headers: { "user-agent": "betterrewards-store-info" },
      signal: AbortSignal.timeout(10_000),
    });
  const id = encodeURIComponent(appStoreId);
  for (const country of LOOKUP_COUNTRIES) {
    const page = await ask(`https://apps.apple.com/${country}/app/id${id}`).catch(() => null);
    // Not sold in this country.
    if (page?.status === 404) continue;
    const listing = page?.ok ? listingFromPage(await page.text()) : null;
    if (listing && listing.screenshots.length > 0) return listing;

    // No page, or one whose drawing data changed: the lookup has the rest.
    const response = await ask(
      `https://itunes.apple.com/lookup?id=${id}&country=${country}&entity=software`,
    ).catch((error: unknown) => {
      if (listing) return null;
      throw error;
    });
    const found = response?.ok ? listingFromLookup(await response.json()) : null;
    if (listing) return { ...listing, screenshots: found?.screenshots ?? [] };
    if (found) return found;
    if (!response?.ok) {
      throw new StoreInfoError(
        "lookup_failed",
        `App Store page ${page?.status ?? "unreachable"}, lookup ${response?.status}`,
      );
    }
  }
  throw new StoreInfoError("app_not_found", `No App Store app with id ${appStoreId}`);
}
