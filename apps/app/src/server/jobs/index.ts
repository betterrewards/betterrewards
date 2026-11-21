import { and, eq, lt } from "drizzle-orm";
import type { Database } from "../db/index";
import { stripeEvents } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { pruneRateLimits } from "../rate-limit";
import { approveDueEntries } from "../services/ledger";
import {
  createPayoutBatch,
  markPayoutFailed,
  markPayoutPaid,
  type PayoutAdapterChoice,
} from "../services/payouts";
import { deliverDueWebhooks } from "../services/webhooks";
import type { StripeGateway } from "../stripe/gateway";
import { processStripeEvent } from "../stripe/process";

// Job handlers run by apps/worker. Kept here so they share the app's services and schema.

export type JobDeps = {
  db: Database;
  gateway: StripeGateway | null;
  jobs: JobSender;
  authSecret: string;
  fetch: typeof fetch;
  now: () => Date;
};

export async function runStripeEventJob(deps: JobDeps, eventId: string) {
  return processStripeEvent({ db: deps.db, gateway: deps.gateway, now: deps.now }, eventId);
}

export async function runApproveDueJob(deps: JobDeps) {
  return { approved: await approveDueEntries(deps.db, deps.now()) };
}

export async function runPayoutBatchJob(deps: JobDeps, adapter: PayoutAdapterChoice) {
  const batchId = await createPayoutBatch(deps.db, { adapter, actorUserId: null, now: deps.now() });
  if (batchId && adapter === "webhook") await deps.jobs.send(QUEUES.webhookDelivery, {});
  return { batchId };
}

/**
 * Delivers due outbound webhooks. For the webhook payout adapter, a successful
 * `payout.confirmed` delivery marks the payout paid; giving up marks it failed (its entries
 * return to the payable pool).
 */
export async function runWebhookDeliveryJob(deps: JobDeps) {
  return deliverDueWebhooks(deps.db, {
    authSecret: deps.authSecret,
    now: deps.now,
    fetch: deps.fetch,
    hooks: {
      onDelivered: async (delivery) => {
        const payoutId = payoutIdOf(delivery.eventType, delivery.payload);
        if (payoutId) {
          await markPayoutPaid(deps.db, payoutId, {
            reference: `webhook:${delivery.eventId}`,
            actorUserId: null,
            now: deps.now(),
          });
        }
      },
      onFailed: async (delivery) => {
        const payoutId = payoutIdOf(delivery.eventType, delivery.payload);
        if (payoutId) {
          await markPayoutFailed(deps.db, payoutId, {
            error: `Webhook delivery failed: ${delivery.lastError ?? "unknown error"}`,
            actorUserId: null,
            now: deps.now(),
          }).catch(() => undefined);
        }
      },
    },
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

function payoutIdOf(eventType: string, payload: unknown): string | null {
  if (eventType !== "payout.confirmed" || typeof payload !== "object" || payload === null)
    return null;
  const data = "data" in payload ? payload.data : null;
  return typeof data === "object" &&
    data !== null &&
    "payout_id" in data &&
    typeof data.payout_id === "string"
    ? data.payout_id
    : null;
}
