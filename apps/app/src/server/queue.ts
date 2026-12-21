import { normalizeConnectionString } from "./db/index";
import { PgBoss } from "pg-boss";

/** Background job queues (pg-boss, Postgres-backed). The worker process runs the handlers. */
export const QUEUES = {
  /** Process one verified Stripe event. data: { eventId } */
  stripeEvent: "stripe-event",
  /** Approve pending ledger entries whose hold period elapsed. Scheduled. */
  approveDue: "approve-due",
  /** Build a payout batch from approved entries. Scheduled or on demand. */
  payoutBatch: "payout-batch",
  /** Deliver due outbound webhooks. Scheduled, and enqueued after new deliveries. */
  webhookDelivery: "webhook-delivery",
  /** Housekeeping: re-enqueue stalled Stripe events, prune rate-limit counters. Scheduled. */
  maintenance: "maintenance",
  /** Archive programs past their end date; retry turning off their Stripe codes. Scheduled. */
  programSweep: "program-sweep",
  /** Daily: prepare a payout batch on the owner's payout day. */
  payoutSchedule: "payout-schedule",
  /** Poll submitted API payouts (PayPal / Wise) to reconcile async terminal states. */
  payoutSync: "payout-sync",
  /** Low-frequency reconciliation of Apple App Store Notification History (renewals, refunds, expirations). */
  appStoreSync: "app-store-sync",
  /** Low-frequency Google Play reconciliation (voidedpurchases.list + targeted expiry-based renewal polling). */
  googlePlaySync: "google-play-sync",
  /** Daily reference exchange rates for the display currency (only once one is chosen). */
  exchangeRates: "exchange-rates",
  /** Daily: the app's App Store listing, for the app link page. */
  storeInfoSync: "store-info-sync",
  /** Mirror one program's customer discount into the App Store and Google Play. data: { programId } */
  storeOfferSync: "store-offer-sync",
  /** Send one notification email. data: services/notifications Notification */
  notification: "notification",
  /** Create imported partners' promotion codes in the payment provider. data: { partnerIds } */
  promotionCode: "promotion-code",
  /** Recompute risk hints (shared payouts, one-time emails, paid-search clicks, self-referrals). Scheduled. */
  riskSweep: "risk-sweep",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const PG_BOSS_SCHEMA = "pgboss";

/** Retries for job handlers (not for outbound webhooks, which keep their own schedule). */
export const JOB_RETRY = { retryLimit: 8, retryDelay: 15, retryBackoff: true, retryDelayMax: 3600 };

export function createBoss(connectionString: string, options: { supervise: boolean }): PgBoss {
  return new PgBoss({
    connectionString: normalizeConnectionString(connectionString),
    schema: PG_BOSS_SCHEMA,
    // Only the worker maintains queues, fires cron schedules and registers itself as an active
    // instance; the app container just sends jobs and should not run background heartbeats.
    supervise: options.supervise,
    schedule: options.supervise,
    registerInstance: options.supervise,
  });
}

/**
 * A short-lived pg-boss for one unit of work, then closed (Cloudflare: connections may not outlive
 * the request or cron tick that opened them). It neither installs the schema (`migrate` does), nor
 * keeps timers, nor registers itself as a long-running instance.
 */
export async function withBoss<T>(
  connectionString: string,
  work: (boss: PgBoss) => Promise<T>,
): Promise<T> {
  const boss = new PgBoss({
    connectionString: normalizeConnectionString(connectionString),
    schema: PG_BOSS_SCHEMA,
    max: 2,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  let stopping = false;
  boss.on("error", (error) => {
    // On Workers, pg's socket reports "closed" once more after the pool has shut down cleanly.
    if (!stopping) console.error("[jobs] queue error", error);
  });
  await boss.start();
  try {
    return await work(boss);
  } finally {
    stopping = true;
    await boss.stop({ graceful: false, close: true });
  }
}

export async function ensureQueues(boss: PgBoss): Promise<void> {
  const existing = new Set((await boss.getQueues()).map((queue) => queue.name));
  for (const name of Object.values(QUEUES)) {
    if (existing.has(name)) continue;
    try {
      await boss.createQueue(name, JOB_RETRY);
    } catch (error) {
      // Another instance created it at the same time (serverless setup).
      if (!(await boss.getQueue(name))) throw error;
    }
  }
}

/** Minimal sending interface used by request handlers (a fake in tests). */
export type JobSender = {
  send(name: QueueName, data: object, options?: { singletonKey?: string }): Promise<unknown>;
  /** Many jobs in one statement; see `sendJobs`. */
  sendMany?(name: QueueName, jobs: readonly QueuedJob[]): Promise<unknown>;
};

export type QueuedJob = { data: object; singletonKey?: string };

/** Sends many jobs at once where the sender can: on serverless each `send` opens its own pg-boss. */
export async function sendJobs(
  sender: JobSender,
  name: QueueName,
  jobs: readonly QueuedJob[],
): Promise<void> {
  if (jobs.length === 0) return;
  if (sender.sendMany) {
    await sender.sendMany(name, jobs);
    return;
  }
  for (const { data, singletonKey } of jobs) {
    await sender.send(name, data, singletonKey ? { singletonKey } : undefined);
  }
}
