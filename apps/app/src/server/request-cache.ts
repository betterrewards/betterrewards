import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Reads shared by the parts of one GET request. Loading a page runs its route guards and every
 * loader on the server, each a separate server function that looks up the session and reads what
 * it needs; the admin layout and the overview, say, both need the onboarding status and the
 * settings row. Within one request those reads give the same answer, so they are made once.
 *
 * Only page loads get a cache: GET requests outside /api/ (see start.ts). They do not write what
 * they read, while a POST may read again after its own write; the few writes a page load makes
 * forget what they change (forgetRequestLoad). Outside a request (jobs, scripts, tests) every
 * read loads.
 */
const storage = new AsyncLocalStorage<object>();

export function withRequestCache<T>(fn: () => T): T {
  return storage.run({}, fn);
}

/**
 * Runs `fn`, and everything it starts, outside the current request's cache: for work that outlives
 * the request (jobs after the response, timers) and reads what it or others write meanwhile.
 */
export function outsideRequestCache<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** Where one read keeps its result, per request. Make one per read, at module level. */
export type RequestSlot<T> = { readonly loads: WeakMap<object, Promise<T>> };

export function requestSlot<T>(): RequestSlot<T> {
  return { loads: new WeakMap() };
}

/** Drops what `slot` holds for the current request, after a write that changes it. */
export function forgetRequestLoad<T>(slot: RequestSlot<T>): void {
  const request = storage.getStore();
  if (request) slot.loads.delete(request);
}

/**
 * `load`'s result, loaded once per request into `slot`. A failed load is forgotten. A Drizzle
 * query is a thenable that runs again each time it is awaited, so it is settled into a promise
 * first.
 */
export function oncePerRequest<T>(slot: RequestSlot<T>, load: () => Promise<T>): Promise<T> {
  const request = storage.getStore();
  if (!request) return load();
  const cached = slot.loads.get(request);
  if (cached) return cached;
  const loading = Promise.resolve(load());
  slot.loads.set(request, loading);
  loading.catch(() => {
    if (slot.loads.get(request) === loading) slot.loads.delete(request);
  });
  return loading;
}

/** Like RequestSlot, for a read that depends on one key (a user id, a partner id). */
export type KeyedRequestSlot<T> = { readonly loads: WeakMap<object, Map<string, Promise<T>>> };

export function keyedRequestSlot<T>(): KeyedRequestSlot<T> {
  return { loads: new WeakMap() };
}

/** `load`'s result for `key`, loaded once per request into `slot`; as oncePerRequest. */
export function oncePerRequestFor<T>(
  slot: KeyedRequestSlot<T>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const request = storage.getStore();
  if (!request) return load();
  let loads = slot.loads.get(request);
  if (!loads) {
    loads = new Map();
    slot.loads.set(request, loads);
  }
  const cached = loads.get(key);
  if (cached) return cached;
  const loading = Promise.resolve(load());
  loads.set(key, loading);
  const kept = loads;
  loading.catch(() => {
    if (kept.get(key) === loading) kept.delete(key);
  });
  return loading;
}
