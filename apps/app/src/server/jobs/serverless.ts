import { billingConnectors } from "../billing/connectors";
import { getContext } from "../context";
import { ensureDatabaseReady } from "../db/setup";
import { type JobSender, type QueueName, withBoss } from "../queue";
import { platformFetch } from "../url-safety";
import { tickSchedules } from "./cron-endpoint";
import { createJobHandlers, type JobDeps } from "./index";
import type { JobSchedule } from "./schedules";
import { claimTickWindow, runTick, TICK_QUEUE_ORDER, type TickResult } from "./tick";

// Background work on serverless deployments (Cloudflare Workers, Vercel) and Docker/Node
// deployments with `JOBS_MODE=inline`, which have no long-running worker: requests work off the
// jobs they queued once they have responded, and a cron trigger or hourly timer calls
// runScheduledTick. Same pg-boss queues and handlers as the Docker worker.

export { claimTickWindow };

/** Works the queues with a short-lived pg-boss, using the current context. */
export async function workQueues(options: {
  now: Date;
  budgetMs: number;
  schedules?: readonly JobSchedule[];
  since?: Date | null;
  queues?: readonly QueueName[];
  supervise?: boolean;
  /** The address emails link to, when it is not the current request's (see cloudflare.ts). */
  appUrl?: string;
}): Promise<TickResult> {
  const ctx = getContext();
  return withBoss(ctx.env.DATABASE_URL, async (boss) => {
    const jobs: JobSender = {
      send: (name, data, sendOptions) => boss.send(name, data, sendOptions ?? {}),
    };
    const deps: JobDeps = {
      db: ctx.db,
      jobs,
      authSecret: ctx.env.AUTH_SECRET,
      fetch: platformFetch,
      now: () => new Date(),
      network: ctx.network,
      mailer: ctx.mailer,
      appUrl: options.appUrl ?? ctx.env.APP_URL,
      env: ctx.env,
    };
    return runTick(boss, createJobHandlers(deps), {
      now: options.now,
      schedules: options.schedules,
      since: options.since,
      queues: options.queues,
      supervise: options.supervise,
      deadline: Date.now() + options.budgetMs,
    });
  });
}

/** The cron tick: queue what fell due since the previous tick, then work every queue. */
export async function runScheduledTick(options: {
  now: Date;
  schedules: readonly JobSchedule[];
  budgetMs: number;
}): Promise<TickResult> {
  const since = await claimTickWindow(getContext().db, options.now);
  const result = await workQueues({ ...options, since, supervise: true });
  if (result.scheduled.length > 0 || result.completed > 0 || result.failed > 0) {
    console.info(
      `[jobs] tick: scheduled ${result.scheduled.join(", ") || "none"}; ` +
        `${result.completed} done, ${result.failed} failed`,
    );
  }
  return result;
}

/** The queues to work after a request: its own, plus what a billing event it queued leads to. */
export function queuesAfterRequest(queued: ReadonlySet<QueueName>): QueueName[] {
  const wanted = new Set(queued);
  for (const { inbox } of billingConnectors()) {
    if (inbox && wanted.has(inbox.queue)) for (const next of inbox.followUps) wanted.add(next);
  }
  return TICK_QUEUE_ORDER.filter((queue) => wanted.has(queue));
}

/** Time spent on a request's own jobs after responding. */
export const AFTER_RESPONSE_BUDGET_MS = 20_000;

/** Works off what a request queued; errors are logged, the cron tick retries. */
export async function workAfterResponse(
  queued: ReadonlySet<QueueName>,
  options: { appUrl?: string } = {},
): Promise<void> {
  try {
    await workQueues({
      now: new Date(),
      budgetMs: AFTER_RESPONSE_BUDGET_MS,
      queues: queuesAfterRequest(queued),
      appUrl: options.appUrl,
    });
  } catch (error) {
    console.error("[jobs] after-response work failed", error);
  }
}

const HOUR_MS = 60 * 60 * 1000;
const INLINE_TICK_BUDGET_MS = 120_000;
/** Small cushion past :00:00.000 UTC so timer jitter never wakes at :59:59.99x. */
const HOUR_BOUNDARY_CUSHION_MS = 500;

/** Milliseconds until the next top of the UTC hour (+500 ms cushion). */
export function msUntilNextHour(nowMs = Date.now()): number {
  return HOUR_MS - (nowMs % HOUR_MS) + HOUR_BOUNDARY_CUSHION_MS;
}

let inlineSchedulerTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Starts the hourly top-of-the-hour scheduler for Docker/Node deployments running with
 * `JOBS_MODE=inline` (no polling worker container). Does not touch the database while sleeping,
 * so serverless Postgres such as Neon can auto-suspend between hourly ticks and user requests.
 */
export function ensureInlineTickScheduler(): void {
  if (inlineSchedulerTimer) return;
  const runTickSafely = async () => {
    try {
      const ctx = getContext();
      await ensureDatabaseReady(ctx.db, ctx.env.DATABASE_URL);
      await runScheduledTick({
        now: new Date(),
        schedules: tickSchedules(ctx.env),
        budgetMs: INLINE_TICK_BUDGET_MS,
      });
    } catch (error) {
      console.error("[jobs] inline hourly tick failed", error);
    } finally {
      if (inlineSchedulerTimer) scheduleNext();
    }
  };
  const scheduleNext = () => {
    const delay = msUntilNextHour();
    inlineSchedulerTimer = setTimeout(() => {
      void runTickSafely();
    }, delay);
    inlineSchedulerTimer.unref();
  };
  scheduleNext();
}

/** Stops the inline scheduler (tests / graceful shutdown). */
export function stopInlineTickScheduler(): void {
  if (!inlineSchedulerTimer) return;
  clearTimeout(inlineSchedulerTimer);
  inlineSchedulerTimer = null;
}
