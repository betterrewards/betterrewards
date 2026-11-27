import type { AttributionStorage, StoredAttribution } from "./types";

export const ATTRIBUTION_STORAGE_KEY = "betterrewards.attribution.v1";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** In-memory fallback storage used in tests or when no persistent adapter is provided. */
export function createMemoryStorage(): AttributionStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const CLICK_ID_PATTERN = /^clk_[0-9a-f]{32}$/;

export function isClickId(value: unknown): value is string {
  return typeof value === "string" && CLICK_ID_PATTERN.test(value);
}

export async function readStoredAttribution(
  storage: AttributionStorage,
  now: number,
): Promise<StoredAttribution | null> {
  try {
    const raw = await storage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (!isClickId(parsed.clickId) || typeof parsed.expiresAt !== "number") return null;
    if (parsed.expiresAt <= now) {
      await storage.removeItem(ATTRIBUTION_STORAGE_KEY);
      return null;
    }
    const attribution = parsed.attribution === "first_click" ? "first_click" : "last_click";
    const accountToken =
      typeof parsed.accountToken === "string" && parsed.accountToken.length > 0
        ? parsed.accountToken
        : undefined;
    return { clickId: parsed.clickId, expiresAt: parsed.expiresAt, attribution, accountToken };
  } catch {
    return null;
  }
}

export async function writeStoredAttribution(
  storage: AttributionStorage,
  value: StoredAttribution,
): Promise<void> {
  try {
    await storage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Losing one capture is better than crashing the host app.
  }
}
