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
import type { Mailer } from "../email/mailer";
import { type NetworkConfig, reportToNetwork, syncNetwork } from "../services/network";
import { sendNotification } from "../services/notifications";
import { queueProgramEndedEmails, sweepPrograms } from "../services/program-lifecycle";
import type { StripeAccount } from "../stripe/account";

// Job handlers run by apps/worker. Kept here so they share the app's services and schema.

export type JobDeps = {
  db: Database;
  gateway: StripeGateway | null;
  /** Coupon and promotion code writes. Null without STRIPE_API_KEY. */
  account: StripeAccount | null;
  jobs: JobSender;
  authSecret: string;
  fetch: typeof fetch;
  now: () => Date;
  /** Null unless NETWORK_URL and NETWORK_PRIVATE_KEY are set. */
  network: NetworkConfig | null;
  /** Null when the worker has no SMTP settings: notifications are then skipped. */
  mailer: Mailer | null;
  appUrl: string | null;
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
  const result = await syncNetwork(deps.db, deps.network, { fetch: deps.fetch, now: deps.now });
  if (!result.skipped && result.received > 0) {
    await deps.jobs.send(QUEUES.notification, {
      type: "network_applications",
      count: result.received,
    });
  }
  return result;
}

/** Closes programs past their end date. */
export async function runProgramSweepJob(deps: JobDeps) {
  const result = await sweepPrograms(deps.db, deps.account, deps.now());
  for (const programId of result.endedProgramIds) {
    await queueProgramEndedEmails(deps.db, deps.jobs, programId);
  }
  return result;
}

/** Sends one queued notification email. */
export async function runNotificationJob(deps: JobDeps, data: unknown) {
  if (!deps.mailer || !deps.appUrl) {
    console.warn("[worker] notification skipped: set SMTP_HOST, EMAIL_FROM and APP_URL");
    return { sent: 0 };
  }
  return {
    sent: await sendNotification({ db: deps.db, mailer: deps.mailer, appUrl: deps.appUrl }, data),
  };
}

export async function runNetworkReportJob(deps: JobDeps) {
  return reportToNetwork(deps.db, deps.network, { fetch: deps.fetch, now: deps.now });
}
