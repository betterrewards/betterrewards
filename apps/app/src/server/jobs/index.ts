import { and, eq, lt } from "drizzle-orm";
import type { Database } from "../db/index";
import { stripeEvents } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { pruneRateLimits } from "../rate-limit";
import { approveDueEntries } from "../services/ledger";
import { createPayoutBatch } from "../services/payouts";
import { deliverDueWebhooks } from "../services/webhooks";
import type { StripeGateway } from "../stripe/gateway";
import { processStripeEvent } from "../stripe/process";
import { type NetworkConfig, reportToNetwork, syncNetwork } from "../services/network";

// Job handlers run by apps/worker. Kept here so they share the app's services and schema.

export type JobDeps = {
  db: Database;
  gateway: StripeGateway | null;
  jobs: JobSender;
  authSecret: string;
  fetch: typeof fetch;
  now: () => Date;
  /** Null unless NETWORK_URL and NETWORK_PRIVATE_KEY are set. */
  network: NetworkConfig | null;
};

export async function runStripeEventJob(deps: JobDeps, eventId: string) {
  return processStripeEvent({ db: deps.db, gateway: deps.gateway, now: deps.now }, eventId);
}

export async function runApproveDueJob(deps: JobDeps) {
  return { approved: await approveDueEntries(deps.db, deps.now()) };
}

/** Scheduled batch creation (PAYOUT_BATCH_CRON). Paying and marking paid stay manual. */
export async function runPayoutBatchJob(deps: JobDeps) {
  return { batchId: await createPayoutBatch(deps.db, { actorUserId: null, now: deps.now() }) };
}

/** Delivers due outbound webhooks (e.g. `payout.confirmed` after a payout is marked paid). */
export async function runWebhookDeliveryJob(deps: JobDeps) {
  return deliverDueWebhooks(deps.db, {
    authSecret: deps.authSecret,
    now: deps.now,
    fetch: deps.fetch,
  });
}

/**
 * Re-enqueues Stripe events that were recorded but never picked up (e.g. the enqueue failed).
 * Failed events are retried by pg-boss and then left for a manual retry from the admin UI.
 */
export async function runMaintenanceJob(deps: JobDeps) {
  const stale = await deps.db
    .select({ id: stripeEvents.id })
    .from(stripeEvents)
    .where(
      and(
        eq(stripeEvents.status, "received"),
        lt(stripeEvents.receivedAt, new Date(deps.now().getTime() - 5 * 60 * 1000)),
      ),
    )
    .limit(100);
  for (const event of stale) {
    await deps.jobs.send(QUEUES.stripeEvent, { eventId: event.id }, { singletonKey: event.id });
  }
  await pruneRateLimits(deps.db, deps.now());
  return { requeued: stale.length };
}

/** Network sync round; does nothing unless the instance is connected. */
export async function runNetworkSyncJob(deps: JobDeps) {
  return syncNetwork(deps.db, deps.network, { fetch: deps.fetch, now: deps.now });
}

export async function runNetworkReportJob(deps: JobDeps) {
  return reportToNetwork(deps.db, deps.network, { fetch: deps.fetch, now: deps.now });
}
