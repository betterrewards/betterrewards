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

// Parsed once per isolate. Hyperdrive's connection string is read on every request and the
// configuration parsed again if it ever changes.
let configCache: { key: string; config: WorkerConfig } | undefined;

function workerConfig(bindings: CloudflareBindings): WorkerConfig {
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(bindings)) {
    if (typeof value === "string") vars[name] = value;
  }
  const databaseUrl = bindings.HYPERDRIVE?.connectionString ?? vars.DATABASE_URL ?? "";
  if (configCache?.key === databaseUrl) return configCache.config;
  const source = {
    ...vars,
    DATABASE_URL: databaseUrl,
    // Cloudflare sets CF-Connecting-IP on every request.
    TRUST_PROXY: vars.TRUST_PROXY || "cloudflare",
  };
  const env = parseEnv(source);
  const schedules = jobSchedules(scheduleEnvSchema.parse(source), { appUrl: env.APP_URL });
  const config = { env, schedules };
  configCache = { key: databaseUrl, config };
  return config;
}

export async function handleFetch(
  app: FetchApp,
  request: Request,
  bindings: CloudflareBindings,
  ctx: WorkerExecutionContext,
): Promise<Response> {
  const { env } = workerConfig(bindings);
  return runInScope({ env, bindings }, async () => {
    const { result, queued } = await trackQueuedJobs(() => app.fetch(request));
    // After the response: the request's writes are committed, and the visitor does not wait.
    if (queued.size > 0) ctx.waitUntil(workAfterResponse(queued));
    return result;
  });
}

export async function handleScheduled(
  controller: WorkerScheduledController,
  bindings: CloudflareBindings,
): Promise<void> {
  const { env, schedules } = workerConfig(bindings);
  await runInScope({ env, bindings }, () =>
    runScheduledTick({
      now: new Date(controller.scheduledTime),
      schedules,
      budgetMs: TICK_BUDGET_MS,
    }),
  );
}
