import { and, eq, isNull, ne, or } from "drizzle-orm";
import { getContext } from "./context";
import { closeDatabase, createDatabase } from "./db/index";
import { jobTicks, settings } from "./db/schema/index";
import { ensureDatabaseReady } from "./db/setup";
import { type Env, parseEnv } from "./env";
import { type JobSchedule, jobSchedules, scheduleEnvSchema } from "./jobs/schedules";
import { runScheduledTick, workAfterResponse } from "./jobs/serverless";
import { type CloudflareBindings, runInScope, trackQueuedJobs } from "./runtime";

// The Cloudflare Worker (entry: src/server.cloudflare.ts). Every request and cron tick runs in
// its own scope (server/runtime.ts). Background jobs use the same pg-boss queues as the Docker
// worker: queued by requests, worked off right after the response, and by a per-minute cron
// tick that also queues the scheduled jobs (*_CRON settings). See server/jobs/serverless.ts.

export type WorkerExecutionContext = { waitUntil(promise: Promise<unknown>): void };
export type WorkerScheduledController = { scheduledTime: number; cron: string };
export type FetchApp = { fetch(request: Request): Promise<Response> };

/** Time a cron tick spends on jobs; the trigger fires again after 60 seconds. */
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
 * APP_URL is optional on Cloudflare, so a one-click deploy works before anyone knows its
 * workers.dev address: requests then use the address they arrived at. Set it once the app has
 * its own domain (and always with TRACKING_DOMAIN, whose requests arrive at another host).
 */
function configuredAppUrl(bindings: CloudflareBindings): string | undefined {
  const vars = stringVars(bindings);
  if (vars.APP_URL) return vars.APP_URL;
  if (vars.TRACKING_DOMAIN) {
    throw new Error("Set APP_URL in wrangler.jsonc: it is required with TRACKING_DOMAIN");
  }
  return undefined;
}

// Parsed once per isolate. Hyperdrive's connection string is read on every request and the
// configuration parsed again if it (or the address the app is reached at) ever changes.
let configCache: { key: string; config: WorkerConfig } | undefined;

function workerConfig(bindings: CloudflareBindings, appUrl: string): WorkerConfig {
  const vars = stringVars(bindings);
  const databaseUrl = databaseUrlOf(bindings);
  const key = `${databaseUrl} ${appUrl}`;
  if (configCache?.key === key) return configCache.config;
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
  configCache = { key, config };
  return config;
}

// The address last stored, so the database is written only when it changes.
let rememberedAppUrl: string | undefined;

/** Without APP_URL: stores the address requests arrive at, for the cron tick's emails. */
async function rememberAppUrl(appUrl: string): Promise<void> {
  if (rememberedAppUrl === appUrl) return;
  try {
    await getContext()
      .db.update(settings)
      .set({ appUrlSeen: appUrl })
      .where(
        and(eq(settings.id, 1), or(isNull(settings.appUrlSeen), ne(settings.appUrlSeen, appUrl))),
      );
    rememberedAppUrl = appUrl;
  } catch (error) {
    console.error("[setup] could not store the app address", error);
  }
}

/** The address stored by rememberAppUrl; null before the app was first opened. */
async function storedAppUrl(databaseUrl: string): Promise<string | null> {
  const db = createDatabase(databaseUrl, { max: 1 });
  try {
    const [row] = await db
      .select({ appUrl: settings.appUrlSeen })
      .from(settings)
      .where(eq(settings.id, 1));
    return row?.appUrl ?? null;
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

// Once per isolate, before the first request touches the database.
let workerReady = false;

async function prepareWorker(env: Env): Promise<void> {
  if (workerReady) return;
  await ensureDatabaseReady(getContext().db, env.DATABASE_URL);
  await assertFreshReads();
  workerReady = true;
}

export async function handleFetch(
  app: FetchApp,
  request: Request,
  bindings: CloudflareBindings,
  ctx: WorkerExecutionContext,
): Promise<Response> {
  const configured = configuredAppUrl(bindings);
  const { env } = workerConfig(bindings, configured ?? new URL(request.url).origin);
  return runInScope({ env, bindings }, async () => {
    try {
      await prepareWorker(env);
    } catch (error) {
      if (!(error instanceof QueryCacheError)) throw error;
      console.error(`[setup] ${QUERY_CACHE_HELP}`);
      return new Response(QUERY_CACHE_HELP, {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
    const { result, queued } = await trackQueuedJobs(() => app.fetch(request));
    // After the response: the request's writes are committed, and the visitor does not wait.
    if (queued.size > 0) ctx.waitUntil(workAfterResponse(queued));
    if (!configured) ctx.waitUntil(rememberAppUrl(env.APP_URL));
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
  await runInScope({ env, bindings }, async () => {
    await prepareWorker(env);
    await runScheduledTick({
      now: new Date(controller.scheduledTime),
      schedules,
      budgetMs: TICK_BUDGET_MS,
    });
  });
}
