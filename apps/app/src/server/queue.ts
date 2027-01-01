import { PgBoss } from "pg-boss";
import { type DatabaseTarget, isShared, normalizeConnectionString } from "./db/index";
import { tenantQueues } from "./db/tenant-queues";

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
  /**
   * Archive programs past their end date; retry turning off their Stripe codes; queue the start
   * emails that are due. Scheduled.
   */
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

/**
 * Retries for job handlers (not for outbound webhooks, which keep their own schedule): from 15
 * seconds, doubling up to an hour, for just over a day. A daily email limit has reset by then.
 */
export const JOB_RETRY = {
  retryLimit: 32,
  retryDelay: 15,
  retryBackoff: true,
  retryDelayMax: 3600,
};

/** A tenant's own queue: jobs carry no tenant, so a queue must hold only one's. */
export const queueName = (target: DatabaseTarget, name: string) =>
  isShared(target) ? `${name}/${target.TENANT_ID}` : name;

/** pg-boss's methods that do not start with a queue's name. */
const UNNAMED = new Set<PropertyKey>(["stop", "on", "once", "off", "supervise"]);

/** `boss` as the target's tenant sees it: the names in QUEUES mean its own queues. */
function forTenant(boss: PgBoss, target: DatabaseTarget): PgBoss {
  if (!isShared(target)) return boss;
  const own: PgBoss = new Proxy(boss, {
    get(source, property) {
      if (property === "start") return () => source.start().then(() => own);
      if (property === "getQueues") {
        const suffix = queueName(target, "").length;
        // Row-level security leaves only the tenant's own.
        return async () =>
          (await source.getQueues()).map((queue) => ({
            ...queue,
            name: queue.name.slice(0, -suffix),
          }));
      }
      const value: unknown = Reflect.get(source, property, source);
      if (typeof value !== "function") return value;
      if (UNNAMED.has(property)) return value.bind(source);
      return (name: unknown, ...rest: unknown[]) => {
        if (typeof name !== "string") throw new TypeError("Name the queue first");
        return Reflect.apply(value, source, [queueName(target, name), ...rest]);
      };
    },
  });
  return own;
}

/** A long-lived pg-boss. A shared database's jobs are worked by ticks (jobs/tick.ts) instead. */
export function createBoss(target: DatabaseTarget, options: { supervise: boolean }): PgBoss {
  if (isShared(target) && options.supervise) {
    throw new Error("TENANT_ID is set: work a shared database's jobs with `tick`, not a worker");
  }
  const own = isShared(target) ? tenantQueues(target, 2) : null;
  const boss = new PgBoss({
    ...(own
      ? { db: own.db, migrate: false }
      : { connectionString: normalizeConnectionString(target.DATABASE_URL) }),
    schema: PG_BOSS_SCHEMA,
    // Only the worker maintains queues, fires cron schedules and registers itself as an active
    // instance; the app container just sends jobs and should not run background heartbeats.
    supervise: options.supervise,
    schedule: options.supervise,
    registerInstance: options.supervise,
  });
  boss.once("stopped", () => void own?.close());
  return forTenant(boss, target);
}

/**
 * A short-lived pg-boss for one unit of work, then closed (Cloudflare: connections may not outlive
 * the request or cron tick that opened them). It neither installs the schema (`migrate` does), nor
 * keeps timers, nor registers itself as a long-running instance.
 */
export async function withBoss<T>(
  target: DatabaseTarget,
  work: (boss: PgBoss) => Promise<T>,
): Promise<T> {
  const own = isShared(target) ? tenantQueues(target, 2) : null;
  const boss = new PgBoss({
    ...(own
      ? { db: own.db }
      : { connectionString: normalizeConnectionString(target.DATABASE_URL), max: 2 }),
    schema: PG_BOSS_SCHEMA,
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
  try {
    await boss.start();
    return await work(forTenant(boss, target));
  } finally {
    stopping = true;
    await boss.stop({ graceful: false, close: true });
    await own?.close();
  }
}

export async function ensureQueues(boss: PgBoss): Promise<void> {
  const existing = new Map((await boss.getQueues()).map((queue) => [queue.name, queue]));
  for (const name of Object.values(QUEUES)) {
    const queue = existing.get(name);
    if (queue) {
      // Made by an earlier version, with other retries.
      if (queue.retryLimit !== JOB_RETRY.retryLimit) await boss.updateQueue(name, JOB_RETRY);
      continue;
    }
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
  send(
    name: QueueName,
    data: object,
    options?: { singletonKey?: string; /** Not before then. */ startAfter?: Date },
  ): Promise<unknown>;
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
