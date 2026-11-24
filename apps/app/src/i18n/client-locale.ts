import { useSyncExternalStore } from "react";
import type { Locale } from "./messages";

let overrideLocale: Locale | null = null;
const listeners = new Set<() => void>();

/**
 * Updates the active locale synchronously on the client so IntlProvider switches immediately,
 * while the server cookie persists the choice for SSR and future page loads.
 */
export function setClientLocale(next: Locale): void {
  overrideLocale = next;
  if (typeof document !== "undefined") {
    document.cookie = `locale=${next}; path=/; max-age=${365 * 24 * 60 * 60}; samesite=lax`;
    document.documentElement.lang = next;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useResolvedLocale(serverLocale: Locale): Locale {
  const client = useSyncExternalStore(
    subscribe,
    () => overrideLocale,
    () => null,
  );
  return client ?? serverLocale;
}
