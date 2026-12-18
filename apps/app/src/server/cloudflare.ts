import { createHash } from "node:crypto";
import { and, eq, isNull, like, ne, or } from "drizzle-orm";
import { closeScopedContext, getContext } from "./context";
import { closeDatabase, createDatabase, databaseIdentity } from "./db/index";
import { jobTicks, networkConnection, settings } from "./db/schema/index";
import { ensureDatabaseReady } from "./db/setup";
import { type Env, parseEnv } from "./env";
import { type JobSchedule, jobSchedules, scheduleEnvSchema } from "./jobs/schedules";
import { runScheduledTick, workAfterResponse } from "./jobs/serverless";
import { LruMap } from "./lru";
import { QUEUES, type QueueName } from "./queue";
import { type CloudflareBindings, runInScope, trackQueuedJobs } from "./runtime";

// The Cloudflare Worker (entry: src/server.cloudflare.ts). Every request and cron tick runs in
// its own scope (server/runtime.ts). Background jobs use the same pg-boss queues as the Docker
// worker: queued by requests, worked off right after the response, and by an hourly cron tick
// that also queues the scheduled jobs (*_CRON settings). See server/jobs/serverless.ts.

export type WorkerExecutionContext = { waitUntil(promise: Promise<unknown>): void };
export type WorkerScheduledController = { scheduledTime: number; cron: string };
export type FetchApp = { fetch(request: Request): Promise<Response> };

/** Time a cron tick spends on jobs before yielding. */
const TICK_BUDGET_MS = 45_000;

type WorkerConfig = { env: Env; schedules: JobSchedule[] };

function stringVars(bindings: CloudflareBindings): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(bindings)) {
    if (typeof value === "string") vars[name] = value;
  }
  return vars;
}

const databaseUrlOf = (bindings: CloudflareBindings) =>
  bindings.HYPERDRIVE?.connectionString ?? stringVars(bindings).DATABASE_URL ?? "";

/**
 * APP_URL is optional on Cloudflare, so neither a one-click deploy nor adding a custom domain
 * needs a code change: requests use the address they arrive at, and the app remembers its
 * address for work outside requests (cron emails, the bare short-link domain), preferring a
 * custom domain over workers.dev. Setting APP_URL pins the address instead.
 */
function configuredAppUrl(bindings: CloudflareBindings): string | undefined {
  return stringVars(bindings).APP_URL || undefined;
}

/** The address Cloudflare gives every Worker, used until the app has its own domain. */
export const isPlatformAddress = (url: string) => new URL(url).hostname.endsWith(".workers.dev");

/** Whether `seen` should replace the remembered address: a custom domain is never replaced by workers.dev. */
export const shouldRemember = (seen: string, remembered: string | null) =>
  seen !== remembered && (!remembered || !isPlatformAddress(seen) || isPlatformAddress(remembered));

/** The address a request runs with: its own, or the app's when it came in on the short-link domain. */
export function requestAppUrl(
  requestUrl: string,
  trackingDomain: string | undefined,
  remembered: string | null,
): string {
  const url = new URL(requestUrl);
  if (trackingDomain && url.hostname === trackingDomain.toLowerCase() && remembered) {
    return remembered;
  }
  return url.origin;
}

// Parsed once per set of bindings in this isolate. Hyperdrive's connection string is read on
// every request and the configuration parsed again if it, the address the app is reached at, or
// any variable ever changes. Bounded, so an entry that calls handleFetch with many different
// bindings keeps only the recent ones.
const CONFIG_CACHE_LIMIT = 64;
const configCache = new LruMap<string, WorkerConfig>(CONFIG_CACHE_LIMIT);

function workerConfig(bindings: CloudflareBindings, appUrl: string): WorkerConfig {
  const vars = stringVars(bindings);
  const databaseUrl = databaseUrlOf(bindings);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        databaseUrl,
        appUrl,
        Object.entries(vars).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ]),
    )
    .digest("hex");
  const cached = configCache.get(fingerprint);
  if (cached) return cached;
  const source = {
    ...vars,
    APP_URL: appUrl,
    DATABASE_URL: databaseUrl,
    // Cloudflare sets CF-Connecting-IP on every request.
    TRUST_PROXY: vars.TRUST_PROXY || "cloudflare",
  };
  const env = parseEnv(source);
  const schedules = jobSchedules(scheduleEnvSchema.parse(source), { appUrl: env.APP_URL });
  const config = { env, schedules };
  configCache.set(fingerprint, config);
  return config;
}

// The address last stored or read in this isolate, per database, so the database is written only
// when it changes and one database's address is never used for another. Keyed without the
// password (databaseIdentity).
const REMEMBERED_APP_URL_LIMIT = 256;
const rememberedAppUrls = new LruMap<string, string | null>(REMEMBERED_APP_URL_LIMIT);

/** Without APP_URL: stores the address requests arrive at, for work outside requests. */
async function rememberAppUrl(databaseUrl: string, appUrl: string): Promise<void> {
  const key = databaseIdentity(databaseUrl);
  const remembered = rememberedAppUrls.get(key);
  if (remembered !== undefined && !shouldRemember(appUrl, remembered)) return;
  try {
    const keepCustomDomain = isPlatformAddress(appUrl)
      ? or(isNull(settings.appUrlSeen), like(settings.appUrlSeen, "%.workers.dev"))
      : undefined;
    await getContext()
      .db.update(settings)
      .set({ appUrlSeen: appUrl })
      .where(
        and(
          eq(settings.id, 1),
          or(isNull(settings.appUrlSeen), ne(settings.appUrlSeen, appUrl)),
          keepCustomDomain,
        ),
      );
    // Without a known address the database may hold a custom domain that workers.dev did not replace.
    if (remembered !== undefined || !isPlatformAddress(appUrl)) {
      rememberedAppUrls.set(key, appUrl);
    }
  } catch (error) {
    console.error("[setup] could not store the app address", error);
  }
}

/**
 * The address stored by rememberAppUrl; null before the app was first opened. `cached` allows
 * this isolate's copy (short-link requests); cron ticks read the database, as a domain may have
 * been added since.
 */
async function storedAppUrl(databaseUrl: string, cached = false): Promise<string | null> {
  const key = databaseIdentity(databaseUrl);
  // Only a known address is served from memory: null (not opened yet) is read again, as the app
  // may have been opened since through another isolate.
  const remembered = cached ? rememberedAppUrls.get(key) : undefined;
  if (remembered) return remembered;
  const db = createDatabase(databaseUrl, { max: 1 });
  try {
    const [row] = await db
      .select({ appUrl: settings.appUrlSeen })
      .from(settings)
      .where(eq(settings.id, 1));
    const appUrl = row?.appUrl ?? null;
    rememberedAppUrls.set(key, appUrl);
    return appUrl;
  } catch {
    return null; // Not set up yet.
  } finally {
    await closeDatabase(db);
  }
}

/** Hyperdrive caches query results unless told not to; betterrewards needs fresh reads. */
export class QueryCacheError extends Error {
  constructor() {
    super("Hyperdrive query caching is on");
    this.name = "QueryCacheError";
  }
}

/**
 * Writes two values and reads each back with the same query. A cached read returns the first
 * value again. (A stale read makes, for example, every sign-in after the first fail.) Each check
 * uses its own row, so Workers starting together do not disturb each other.
 */
async function assertFreshReads(): Promise<void> {
  const { db } = getContext();
  const id = `hyperdrive-cache-check:${crypto.randomUUID()}`;
  const read = async () => {
    const [row] = await db
      .select({ at: jobTicks.lastTickAt })
      .from(jobTicks)
      .where(eq(jobTicks.id, id));
    return row?.at.getTime();
  };
  try {
    for (const at of [Date.UTC(2000, 0, 1), Date.UTC(2000, 0, 2)]) {
      await db
        .insert(jobTicks)
        .values({ id, lastTickAt: new Date(at) })
        .onConflictDoUpdate({ target: jobTicks.id, set: { lastTickAt: new Date(at) } });
      if ((await read()) !== at) throw new QueryCacheError();
    }
  } finally {
    await db.delete(jobTicks).where(eq(jobTicks.id, id));
  }
}

const QUERY_CACHE_HELP = `betterrewards needs Hyperdrive query caching turned off.

In the Cloudflare dashboard, open Storage & databases → Hyperdrive, select this Worker's
configuration, open Settings and disable Caching. Or run:

  npx wrangler hyperdrive update <hyperdrive-id> --caching-disabled

Then reload this page (allow a minute for the change to reach every location).
`;

// Databases whose Hyperdrive read freshness was checked in this isolate (ensureDatabaseReady
// remembers the migrations itself).
const FRESH_READS_LIMIT = 512;
const freshReadsChecked = new LruMap<string, true>(FRESH_READS_LIMIT);

/** Before the first request for a database touches it: migrations, queues, fresh reads. */
async function prepareWorker(env: Env, hasHyperdrive: boolean): Promise<void> {
  await ensureDatabaseReady(getContext().db, env.DATABASE_URL);
  // Only Hyperdrive can serve stale cached reads; direct Postgres / Neon -pooler connections do not.
  if (!hasHyperdrive) return;
  const key = databaseIdentity(env.DATABASE_URL);
  if (freshReadsChecked.get(key)) return;
  await assertFreshReads();
  freshReadsChecked.set(key, true);
}

// Databases whose pending NETWORK_REGISTRATION_CODE was checked in this isolate.
const registrationChecked = new LruMap<string, true>(FRESH_READS_LIMIT);

/**
 * An instance given NETWORK_REGISTRATION_CODE registers after its first request rather than at
 * the next scheduled sync, hours later. Once per database and isolate; a no-op once registered.
 */
async function registerAfterResponse(env: Env, appUrl: string): Promise<void> {
  if (!env.NETWORK_PRIVATE_KEY || !env.NETWORK_REGISTRATION_CODE) return;
  const key = databaseIdentity(env.DATABASE_URL);
  if (registrationChecked.get(key)) return;
  registrationChecked.set(key, true);
  const ctx = getContext();
  const [connected] = await ctx.db
    .select({ id: networkConnection.id })
    .from(networkConnection)
    .where(eq(networkConnection.id, 1));
  if (connected) return;
  await ctx.jobs.send(QUEUES.networkSync, {}, { singletonKey: "network-sync" });
  await workAfterResponse(new Set([QUEUES.networkSync]), { appUrl });
}

const STATIC_NON_DB_PATHS = new Set([
  "/api/health",
  "/robots.txt",
  "/favicon.ico",
  "/favicon.svg",
  "/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png",
]);

/**
 * Paths that never need the database (health probes, robots.txt, icons, and common scanner 404s
 * on the app host), so cold requests to them never wake a scale-to-zero Postgres database.
 */
export function skipsDatabaseSetup(pathname: string, onTrackingHost: boolean): boolean {
  if (STATIC_NON_DB_PATHS.has(pathname)) return true;
  if (onTrackingHost) return false;
  return (
    pathname.startsWith("/wp-") ||
    pathname.startsWith("/.env") ||
    pathname.startsWith("/.git") ||
    pathname.endsWith(".php")
  );
}

/**
 * The address emails from a request's jobs link to. A request that came in on workers.dev after
 * the app got its own domain (an owner approving a partner there, say) still links to the domain.
 */
async function jobsAppUrl(
  current: string,
  configured: string | undefined,
  bindings: CloudflareBindings,
): Promise<string> {
  if (configured || !isPlatformAddress(current)) return current;
  const stored = await storedAppUrl(databaseUrlOf(bindings));
  return stored && !isPlatformAddress(stored) ? stored : current;
}

export async function handleFetch(
  app: FetchApp,
  request: Request,
  bindings: CloudflareBindings,
  ctx: WorkerExecutionContext,
): Promise<Response> {
  const configured = configuredAppUrl(bindings);
  const trackingDomain = stringVars(bindings).TRACKING_DOMAIN;
  const requestUrl = new URL(request.url);
  const onTrackingHost = Boolean(
    !configured && trackingDomain && requestUrl.hostname === trackingDomain.toLowerCase(),
  );
  const skipSetup = skipsDatabaseSetup(requestUrl.pathname, onTrackingHost);
  const appUrl =
    configured ??
    requestAppUrl(
      request.url,
      trackingDomain,
      onTrackingHost ? await storedAppUrl(databaseUrlOf(bindings), true) : null,
    );
  const { env } = workerConfig(bindings, appUrl);
  const hasHyperdrive = Boolean(bindings.HYPERDRIVE);
  return runInScope({ env, bindings }, async () => {
    if (!skipSetup) {
      try {
        await prepareWorker(env, hasHyperdrive);
      } catch (error) {
        if (!(error instanceof QueryCacheError)) {
          await closeScopedContext();
          throw error;
        }
        await closeScopedContext();
        console.error(`[setup] ${QUERY_CACHE_HELP}`);
        return new Response(QUERY_CACHE_HELP, {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
    }
    let result: Response;
    let queued: ReadonlySet<QueueName>;
    try {
      ({ result, queued } = await trackQueuedJobs(() => app.fetch(request)));
    } catch (error) {
      await closeScopedContext();
      throw error;
    }
    // After the response: the request's writes are committed, and the visitor does not wait.
    const background: Promise<unknown>[] = [];
    if (queued.size > 0) {
      background.push(
        jobsAppUrl(env.APP_URL, configured, bindings).then((jobsUrl) =>
          workAfterResponse(queued, { appUrl: jobsUrl }),
        ),
      );
    }
    if (!configured && !onTrackingHost && !skipSetup && result.status < 400) {
      background.push(rememberAppUrl(env.DATABASE_URL, env.APP_URL));
    }
    if (!skipSetup && !onTrackingHost) {
      background.push(
        registerAfterResponse(env, env.APP_URL).catch((error) =>
          console.error("[network] registration after the first request failed", error),
        ),
      );
    }
    ctx.waitUntil(
      (async () => {
        try {
          await Promise.allSettled(background);
        } finally {
          await closeScopedContext().catch((error) =>
            console.error("[db] failed to close scoped database pool", error),
          );
        }
      })(),
    );
    return result;
  });
}

export async function handleScheduled(
  controller: WorkerScheduledController,
  bindings: CloudflareBindings,
): Promise<void> {
  const appUrl = configuredAppUrl(bindings) ?? (await storedAppUrl(databaseUrlOf(bindings)));
  if (!appUrl) {
    console.info("[jobs] tick skipped: the app was not opened yet and APP_URL is not set");
    return;
  }
  const { env, schedules } = workerConfig(bindings, appUrl);
  const hasHyperdrive = Boolean(bindings.HYPERDRIVE);
  await runInScope({ env, bindings }, async () => {
    try {
      await prepareWorker(env, hasHyperdrive);
      await runScheduledTick({
        now: new Date(controller.scheduledTime),
        schedules,
        budgetMs: TICK_BUDGET_MS,
      });
    } finally {
      await closeScopedContext();
    }
  });
}
