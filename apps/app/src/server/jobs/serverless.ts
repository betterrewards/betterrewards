import { billingConnectors } from "../billing/connectors";
import { getContext } from "../context";
import { ensureDatabaseReady } from "../db/setup";
import { type JobSender, type QueueName, withBoss } from "../queue";
import { outsideRequestCache } from "../request-cache";
import { wakeBinding } from "../runtime";
import { platformFetch } from "../url-safety";
import { cronMatches, parseCron } from "./cron";
import { tickSchedules } from "./cron-endpoint";
import { createJobHandlers, type JobDeps } from "./index";
import type { JobSchedule } from "./schedules";
import { claimTickWindow, runTick, TICK_QUEUE_ORDER, type TickResult } from "./tick";
import { wakeForNextJob } from "./wake";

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
  // A request may start this (after its response, or a cron call); jobs read what they write, so
  // never through the request's cache (request-cache.ts).
  return outsideRequestCache(async () => {
    const result = await withBoss(ctx.env, async (boss) => {
      const jobs: JobSender = {
        send: (name, data, sendOptions) => boss.send(name, data, sendOptions ?? {}),
      };
      const deps: JobDeps = {
        db: ctx.db,
        jobs,
        authSecret: ctx.env.AUTH_SECRET,
        previousAuthSecret: ctx.env.PREVIOUS_AUTH_SECRET,
        fetch: platformFetch,
        now: () => new Date(),
        allowPrivateWebhooks: ctx.env.ALLOW_PRIVATE_WEBHOOK_URLS,
        mailer: ctx.mailer,
        appUrl: options.appUrl ?? ctx.env.APP_URL,
        poweredBy: ctx.env.POWERED_BY,
        trackingDomain: ctx.env.TRACKING_DOMAIN,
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
    const wake = wakeBinding();
    if (wake) {
      // The jobs are done; the cron tick covers a wake that could not be asked for.
      await wakeForNextJob(ctx.db, ctx.env, wake).catch((error) =>
        console.error("[jobs] could not ask for the next tick", error),
      );
    }
    return result;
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

/**
 * Milliseconds until the next UTC top-of-hour where at least one schedule is due (at most 24 h).
 * With the default 6-hour schedules this sleeps 6 hours between ticks, while still honoring custom
 * hourly crons.
 */
export function msUntilNextScheduledTick(
  schedules: readonly JobSchedule[],
  nowMs = Date.now(),
): number {
  const specs = schedules
    .map((schedule) => (schedule.cron ? parseCron(schedule.cron) : null))
    .filter((spec): spec is NonNullable<typeof spec> => spec !== null);
  const firstHourMs = nowMs + (HOUR_MS - (nowMs % HOUR_MS));
  if (specs.length === 0) return firstHourMs - nowMs + HOUR_BOUNDARY_CUSHION_MS;
  for (let offsetHours = 0; offsetHours < 24; offsetHours += 1) {
    const candidateMs = firstHourMs + offsetHours * HOUR_MS;
    const candidate = new Date(candidateMs);
    if (specs.some((spec) => cronMatches(spec, candidate))) {
      return candidateMs - nowMs + HOUR_BOUNDARY_CUSHION_MS;
    }
  }
  return firstHourMs - nowMs + HOUR_BOUNDARY_CUSHION_MS;
}

let inlineSchedulerTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Starts the top-of-the-hour scheduler for Docker/Node deployments running with
 * `JOBS_MODE=inline` (no polling worker container). Does not touch the database while sleeping,
 * so serverless Postgres such as Neon can auto-suspend between ticks and user requests.
 */
export function ensureInlineTickScheduler(): void {
  if (inlineSchedulerTimer) return;
  const runTickSafely = async () => {
    try {
      const ctx = getContext();
      await ensureDatabaseReady(ctx.db, ctx.env);
      await runScheduledTick({
        now: new Date(),
        schedules: tickSchedules(),
        budgetMs: INLINE_TICK_BUDGET_MS,
      });
    } catch (error) {
      console.error("[jobs] inline scheduled tick failed", error);
    } finally {
      if (inlineSchedulerTimer) scheduleNext();
    }
  };
  const scheduleNext = () => {
    const schedules = tickSchedules();
    const delay = msUntilNextScheduledTick(schedules);
    inlineSchedulerTimer = setTimeout(() => {
      void runTickSafely();
    }, delay);
    inlineSchedulerTimer.unref();
  };
  // The first request starts the timer; its ticks must not share that request's cache.
  outsideRequestCache(scheduleNext);
}

/** Stops the inline scheduler (tests / graceful shutdown). */
export function stopInlineTickScheduler(): void {
  if (!inlineSchedulerTimer) return;
  clearTimeout(inlineSchedulerTimer);
  inlineSchedulerTimer = null;
}
