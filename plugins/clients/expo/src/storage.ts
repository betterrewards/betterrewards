import type { AttributionStorage, SecureStoreLike, StoredAttribution } from "./types.js";

export const ATTRIBUTION_STORAGE_KEY = "betterrewards.attribution.v1";
export const INSTALL_REFERRER_STORAGE_KEY = "betterrewards.install_referrer_handled.v1";
export const ACCOUNT_STORAGE_KEY = "betterrewards.account.v1";
/** The user id whose sign-up `identify` has not told the instance yet. */
export const SIGNUP_STORAGE_KEY = "betterrewards.signup.v1";
/** Purchase reports the instance has not answered yet. */
export const REPORTS_STORAGE_KEY = "betterrewards.reports.v1";
/** The purchases the instance has accepted a report of. */
export const REPORTED_STORAGE_KEY = "betterrewards.reported.v1";
/** A secure store holds about 2 KB per key; a purchase token takes some 200 characters. */
const MAX_PENDING_REPORTS = 5;
export const PENDING_REPORT_DAYS = 30;
/** The last characters of an id are enough to recognise it, and keep the list small. */
const REPORTED_ID_LENGTH = 32;
const MAX_REPORTED = 30;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isSecureStoreLike = (value: AttributionStorage | SecureStoreLike): value is SecureStoreLike =>
  "getItemAsync" in value && typeof value.getItemAsync === "function";

/** Wraps `expo-secure-store` into an `AttributionStorage` adapter. */
export function fromSecureStore(store: SecureStoreLike): AttributionStorage {
  return {
    getItem: (key) => store.getItemAsync(key),
    setItem: (key, value) => store.setItemAsync(key, value),
    removeItem: (key) => store.deleteItemAsync(key),
  };
}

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

/**
 * Resolves the native Expo SecureStore module when present in an Expo build, otherwise falls back
 * to in-memory storage, with a warning in a native build: there the click would be lost on the
 * next launch, and Android would read the Install Referrer and report it again on every launch.
 */
export function createDefaultStorage(
  root: unknown = globalThis,
  warn: (message: string) => void = console.warn,
): AttributionStorage {
  if (isRecord(root) && isRecord(root.expo) && isRecord(root.expo.modules)) {
    const secure = root.expo.modules.ExpoSecureStore;
    if (
      isRecord(secure) &&
      typeof secure.getValueWithKeyAsync === "function" &&
      typeof secure.setValueWithKeyAsync === "function" &&
      typeof secure.deleteValueWithKeyAsync === "function"
    ) {
      const getVal = secure.getValueWithKeyAsync;
      const setVal = secure.setValueWithKeyAsync;
      const delVal = secure.deleteValueWithKeyAsync;
      return {
        async getItem(key) {
          const result: unknown = await getVal.call(secure, key, {});
          return typeof result === "string" ? result : null;
        },
        async setItem(key, value) {
          await setVal.call(secure, value, key, {});
        },
        async removeItem(key) {
          await delVal.call(secure, key, {});
        },
      };
    }
    warn(
      "[betterrewards] expo-secure-store is not installed, so referrals are kept in memory and " +
        "lost when the app restarts. Install expo-secure-store or pass a `storage` adapter.",
    );
  }
  return createMemoryStorage();
}

export function resolveStorage(
  storage?: AttributionStorage | SecureStoreLike,
  warn: (message: string) => void = console.warn,
): AttributionStorage {
  if (!storage) return warnOnWriteFailure(createDefaultStorage(undefined, warn), warn);
  return warnOnWriteFailure(isSecureStoreLike(storage) ? fromSecureStore(storage) : storage, warn);
}

/**
 * Storage errors never reach the host app (the callers below swallow them), but a store that
 * cannot write loses every referral on the next launch without a trace. Say so once, with the
 * cause: on an iOS simulator it is usually an unsigned build without keychain entitlements.
 */
function warnOnWriteFailure(
  storage: AttributionStorage,
  warn: (message: string) => void,
): AttributionStorage {
  let warned = false;
  const report = (error: unknown) => {
    if (warned) return;
    warned = true;
    const cause = error instanceof Error ? error.message : String(error);
    warn(
      `[betterrewards] Could not write to storage (${cause}), so referrals are lost when the ` +
        "app restarts. On an iOS simulator this usually means an unsigned build without keychain " +
        "entitlements.",
    );
  };
  return {
    getItem: (key) => storage.getItem(key),
    async setItem(key, value) {
      try {
        await storage.setItem(key, value);
      } catch (error) {
        report(error);
        throw error;
      }
    },
    async removeItem(key) {
      try {
        await storage.removeItem(key);
      } catch (error) {
        report(error);
        throw error;
      }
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
    return {
      clickId: parsed.clickId,
      expiresAt: parsed.expiresAt,
      attribution,
      ...(typeof parsed.account === "string" ? { account: parsed.account } : {}),
      ...(typeof parsed.boundAccount === "string" ? { boundAccount: parsed.boundAccount } : {}),
    };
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

export async function clearStoredAttribution(storage: AttributionStorage): Promise<void> {
  try {
    await storage.removeItem(ATTRIBUTION_STORAGE_KEY);
  } catch {
    // Never crash the host app on storage errors.
  }
}

export async function hasHandledInstallReferrer(storage: AttributionStorage): Promise<boolean> {
  try {
    return (await storage.getItem(INSTALL_REFERRER_STORAGE_KEY)) === "1";
  } catch {
    return false;
  }
}

export async function markInstallReferrerHandled(storage: AttributionStorage): Promise<void> {
  try {
    await storage.setItem(INSTALL_REFERRER_STORAGE_KEY, "1");
  } catch {
    // Never crash the host app on storage errors.
  }
}

/** The app's own user id given to `identify`, remembered until sign-out. */
export async function readStoredAccount(storage: AttributionStorage): Promise<string | null> {
  try {
    const value = await storage.getItem(ACCOUNT_STORAGE_KEY);
    return value?.trim() || null;
  } catch {
    return null;
  }
}

export async function writeStoredAccount(
  storage: AttributionStorage,
  externalAccountId: string | null,
): Promise<void> {
  try {
    if (externalAccountId) {
      await storage.setItem(ACCOUNT_STORAGE_KEY, externalAccountId);
    } else {
      await storage.removeItem(ACCOUNT_STORAGE_KEY);
    }
  } catch {
    // Never crash the host app on storage errors.
  }
}

export type PendingReport = { id: string; at: number; payload: Record<string, string> };

/** Purchase reports still to be sent, oldest first. */
export async function readPendingReports(
  storage: AttributionStorage,
  now: number,
): Promise<PendingReport[]> {
  try {
    const parsed: unknown = JSON.parse((await storage.getItem(REPORTS_STORAGE_KEY)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const oldest = now - PENDING_REPORT_DAYS * 86_400_000;
    return parsed.flatMap((item: unknown) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.at !== "number") return [];
      if (!isRecord(item.payload) || item.at <= oldest) return [];
      const fields = Object.entries(item.payload).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      );
      return [{ id: item.id, at: item.at, payload: Object.fromEntries(fields) }];
    });
  } catch {
    return [];
  }
}

export async function writePendingReports(
  storage: AttributionStorage,
  reports: readonly PendingReport[],
): Promise<void> {
  try {
    if (reports.length > 0) {
      await storage.setItem(
        REPORTS_STORAGE_KEY,
        JSON.stringify(reports.slice(-MAX_PENDING_REPORTS)),
      );
    } else {
      await storage.removeItem(REPORTS_STORAGE_KEY);
    }
  } catch {
    // Never crash the host app on storage errors.
  }
}

async function readReportedPurchases(storage: AttributionStorage): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse((await storage.getItem(REPORTED_STORAGE_KEY)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export async function isReportedPurchase(
  storage: AttributionStorage,
  id: string,
): Promise<boolean> {
  return (await readReportedPurchases(storage)).includes(id.slice(-REPORTED_ID_LENGTH));
}

export async function rememberReportedPurchase(
  storage: AttributionStorage,
  id: string,
): Promise<void> {
  const short = id.slice(-REPORTED_ID_LENGTH);
  const others = (await readReportedPurchases(storage)).filter((known) => known !== short);
  try {
    await storage.setItem(
      REPORTED_STORAGE_KEY,
      JSON.stringify([...others, short].slice(-MAX_REPORTED)),
    );
  } catch {
    // Reported again on the next start, which the instance recognises.
  }
}

/** The user id whose sign-up is still to be sent, if any. */
export async function readPendingSignup(storage: AttributionStorage): Promise<string | null> {
  try {
    return (await storage.getItem(SIGNUP_STORAGE_KEY))?.trim() || null;
  } catch {
    return null;
  }
}

export async function writePendingSignup(
  storage: AttributionStorage,
  externalAccountId: string | null,
): Promise<void> {
  try {
    if (externalAccountId) {
      await storage.setItem(SIGNUP_STORAGE_KEY, externalAccountId);
    } else {
      await storage.removeItem(SIGNUP_STORAGE_KEY);
    }
  } catch {
    // Never crash the host app on storage errors.
  }
}
