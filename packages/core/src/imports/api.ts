import { ImportSourceError, type ImportSourceAccess } from "./source";

// What reading another platform's API takes, whichever platform it is: answers in JSON, one page
// after another, waiting when it is asked to, and an error the owner can act on. The platform's
// own package holds the rest: its paths, its fields and how it numbers pages.

/** Per list. Some platforms count everyone who only signed up, so this is generous. */
const MAX_ITEMS = 30_000;
const TIMEOUT_MS = 20_000;
const MAX_TRIES = 4;
const MAX_WAIT_SECONDS = 60;
/** When the platform limits us without saying for how long. */
const DEFAULT_WAIT_SECONDS = 15;

export type ImportApiOptions = {
  /** The platform's own name, for the messages. */
  name: string;
  /** What every path is added to. */
  url: string;
  authorization: string;
  /** What a refused request means, where the platform says more than its status does. */
  refusal?(status: number, body: object | null): ImportSourceError | null;
};

/** A name with several values is sent once for each. */
export type ImportApiQuery = Record<string, string | readonly string[]>;

export type ImportApiPage<T> = {
  items: T[];
  /** Where the next page starts; null after the last one, undefined when there is no telling. */
  next: string | null | undefined;
  /** How many items all pages have, when the platform says so. */
  total?: number;
};

export type ImportApi = {
  get(path: string, query?: ImportApiQuery): Promise<object>;
  /** The objects of a list. Their fields are as documented, so read each as if it might be missing. */
  items<T extends object>(list: unknown): T[];
  /** Every item of a paged list, each once, or an error; never a part of them. */
  all<T extends { id: string }>(
    what: string,
    readPage: (cursor: string | null) => Promise<ImportApiPage<T>>,
  ): Promise<T[]>;
};

const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** `Retry-After`, or the `RateLimit-Reset` draft, which some send as a time and not a duration. */
function secondsToWait(headers: Headers): number {
  const asked = Number(headers.get("retry-after") ?? headers.get("ratelimit-reset"));
  const seconds = asked > 1e9 ? Math.ceil(asked - Date.now() / 1000) : asked;
  return seconds > 0 ? Math.min(seconds, MAX_WAIT_SECONDS) : DEFAULT_WAIT_SECONDS;
}

export function importApi(access: ImportSourceAccess, options: ImportApiOptions): ImportApi {
  const { name } = options;
  // Called on its own, not as `access.fetch(…)`: Workers reject the global fetch with another `this`.
  const { fetch: request } = access;
  const unexpected = () =>
    new ImportSourceError("unavailable", `${name} answered in a way we do not understand`);

  function refusal(status: number, body: object | null): ImportSourceError {
    const known = options.refusal?.(status, body);
    if (known) return known;
    if (status === 401 || status === 403) {
      return new ImportSourceError("invalid_key", `${name} does not accept this API key`);
    }
    return new ImportSourceError("unavailable", `${name} answered with an error (${status})`);
  }

  return {
    /** One GET. Waits as long as the platform asks, and tries again after an outage. */
    async get(path, query = {}) {
      const url = new URL(`${options.url}${path}`);
      for (const [key, value] of Object.entries(query)) {
        for (const one of typeof value === "string" ? [value] : value) {
          url.searchParams.append(key, one);
        }
      }
      for (let attempt = 1; ; attempt++) {
        const last = attempt === MAX_TRIES;
        let response: Response;
        let body: object | null;
        try {
          response = await request(url.href, {
            headers: { accept: "application/json", authorization: options.authorization },
            // The key goes to the platform itself and nowhere it might point to.
            redirect: "manual",
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          const json: unknown = await response.json().catch(() => null);
          body = typeof json === "object" ? json : null;
        } catch {
          if (last) throw new ImportSourceError("unavailable", `${name} did not answer`);
          await wait(attempt);
          continue;
        }
        if (response.ok) {
          if (!body) throw unexpected();
          return body;
        }
        if (response.status === 429) {
          if (last) {
            throw new ImportSourceError(
              "rate_limited",
              `${name} is limiting how fast we may read. Try again in a few minutes.`,
            );
          }
          await wait(secondsToWait(response.headers));
          continue;
        }
        if (response.status < 500 || last) throw refusal(response.status, body);
        await wait(attempt);
      }
    },

    items<T extends object>(list: unknown): T[] {
      if (!Array.isArray(list)) throw unexpected();
      return list.filter((item): item is T => typeof item === "object" && item !== null);
    },

    async all(what, readPage) {
      // By id: a list may move under us while we read it, and show an item twice.
      const all = new Map<string, Awaited<ReturnType<typeof readPage>>["items"][number]>();
      for (let cursor: string | null = null; ;) {
        const page = await readPage(cursor);
        for (const item of page.items) {
          if (typeof item.id !== "string") throw unexpected();
          if (!all.has(item.id)) all.set(item.id, item);
        }
        if (Math.max(all.size, page.total ?? 0) > MAX_ITEMS) {
          throw new ImportSourceError(
            "too_large",
            `This ${name} program has more than ${MAX_ITEMS} ${what}, too many to read in one go`,
          );
        }
        if (page.next === null) return [...all.values()];
        // Without a new cursor the rest cannot be read, and a part of the list is not an import.
        if (!page.next || page.next === cursor) throw unexpected();
        cursor = page.next;
      }
    },
  };
}
