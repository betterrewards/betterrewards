import { eq } from "drizzle-orm";
import { billingConnectors } from "../billing/connectors";
import { getContext } from "../context";
import type { Database } from "../db/index";
import { jobTicks } from "../db/schema/index";
import { type JobSender, type QueueName, withBoss } from "../queue";
import { platformFetch } from "../url-safety";
import { createJobHandlers, type JobDeps } from "./index";
import type { JobSchedule } from "./schedules";
import { runTick, TICK_QUEUE_ORDER, type TickResult } from "./tick";

// Background work on serverless deployments (Cloudflare Workers, Vercel), which have no
// long-running worker: requests work off the jobs they queued once they have responded, and a
// cron trigger calls runScheduledTick. Same pg-boss queues and handlers as the Docker worker.

const TICK_ROW = "schedules";

/**
 * Records this tick and returns when the previous one ran (null on the very first tick). Ticks
 * that overlap get disjoint windows, so a schedule is queued once.
 */
export async function claimTickWindow(db: Database, now: Date): Promise<Date | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(jobTicks).where(eq(jobTicks.id, TICK_ROW)).for("update");
    if (!row) {
      await tx.insert(jobTicks).values({ id: TICK_ROW, lastTickAt: now }).onConflictDoNothing();
      return null;
    }
    // A late or duplicate trigger: nothing new is due.
    if (row.lastTickAt >= now) return now;
    await tx.update(jobTicks).set({ lastTickAt: now }).where(eq(jobTicks.id, TICK_ROW));
    return row.lastTickAt;
  });
}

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
