import type { PgBoss } from "pg-boss";
import { QUEUES, type QueueName } from "../queue";
import { cronDueBetween, cronMatches, parseCron } from "./cron";
import type { JobSchedule } from "./schedules";

// Background work without a long-running worker (Cloudflare): a cron trigger calls this every
// minute, and a request that queued jobs calls it once it has responded. It works off the same
// pg-boss queues the Docker worker uses, with the same handlers and retry policy, so either can
// process jobs the other queued.

export type JobHandlers = Record<QueueName, (data: unknown) => Promise<unknown>>;

/** The pg-boss calls a tick makes (a fake in tests). */
export type TickBoss = Pick<PgBoss, "sendThrottled" | "fetch" | "complete" | "fail" | "supervise">;

/** Most time-sensitive first: payments and emails before housekeeping. */
export const TICK_QUEUE_ORDER: readonly QueueName[] = [
  QUEUES.stripeEvent,
  QUEUES.notification,
  QUEUES.webhookDelivery,
  QUEUES.approveDue,
  QUEUES.payoutSchedule,
  QUEUES.payoutBatch,
  QUEUES.programSweep,
  QUEUES.maintenance,
  QUEUES.networkSync,
  QUEUES.networkReport,
];

export type TickOptions = {
  now: Date;
  /** Scheduled jobs that are due are queued first (the cron tick only). */
  schedules?: readonly JobSchedule[];
  /**
   * The previous tick. Schedules due at any minute since then are queued; without it, only
   * those due in the minute of `now`.
   */
  since?: Date | null;
  /** Which queues to work, in this order. Default: all. */
  queues?: readonly QueueName[];
  /** pg-boss maintenance: expire stuck jobs, schedule retries, archive old jobs. */
  supervise?: boolean;
  /** Epoch ms after which no new batch is fetched. */
  deadline: number;
  batchSize?: number;
  clock?: () => number;
};

export type TickResult = { scheduled: QueueName[]; completed: number; failed: number };

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runTick(
  boss: TickBoss,
  handlers: JobHandlers,
  options: TickOptions,
): Promise<TickResult> {
  const clock = options.clock ?? Date.now;
  const batchSize = options.batchSize ?? 5;
  const result: TickResult = { scheduled: [], completed: 0, failed: 0 };

  for (const schedule of options.schedules ?? []) {
    if (!schedule.cron) continue;
    const spec = parseCron(schedule.cron);
    if (!spec) {
      console.warn(`[jobs] unsupported cron "${schedule.cron}" for ${schedule.queue}; skipped`);
      continue;
    }
    const due = options.since
      ? cronDueBetween(spec, options.since, options.now)
      : cronMatches(spec, options.now);
    if (!due) continue;
    // One job per queue per minute, even if the trigger fires twice.
    const id = await boss.sendThrottled(schedule.queue, {}, null, 60, schedule.queue);
    if (id) result.scheduled.push(schedule.queue);
  }

  if (options.supervise) await boss.supervise();

  for (const queue of options.queues ?? TICK_QUEUE_ORDER) {
    while (clock() < options.deadline) {
      const jobs = await boss.fetch(queue, { batchSize });
      for (const job of jobs) {
        try {
          await handlers[queue](job.data);
          await boss.complete(queue, job.id);
          result.completed += 1;
        } catch (error) {
          result.failed += 1;
          console.error(`[jobs] ${queue} job ${job.id} failed`, error);
          // pg-boss retries it with backoff (JOB_RETRY), from the next tick on.
          await boss.fail(queue, job.id, { message: errorMessage(error) });
        }
      }
      if (jobs.length < batchSize) break;
    }
  }
  return result;
}
