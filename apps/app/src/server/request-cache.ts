import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Reads shared by the parts of one GET request. Loading a page runs its route guards and every
 * loader on the server, each a separate server function that looks up the session and reads what
 * it needs; the admin layout and the overview, say, both need the onboarding status and the
 * settings row. Within one request those reads give the same answer, so they are made once.
 *
 * Only GET requests get a cache (see start.ts): they do not write what they read, while a POST
 * may read again after its own write. Outside a request (jobs, scripts, tests) every read loads.
 */
const storage = new AsyncLocalStorage<object>();

export function withRequestCache<T>(fn: () => T): T {
  return storage.run({}, fn);
}

/** Where one read keeps its result, per request. Make one per read, at module level. */
export type RequestSlot<T> = { readonly loads: WeakMap<object, Promise<T>> };

export function requestSlot<T>(): RequestSlot<T> {
  return { loads: new WeakMap() };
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
