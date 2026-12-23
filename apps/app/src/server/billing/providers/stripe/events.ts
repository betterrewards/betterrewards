import { and, eq, lt } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { billingEvents } from "../../../db/schema/index";
import { type JobSender, QUEUES } from "../../../queue";
import { deliverWebhooksSoon } from "../../../services/change-events";
import { installCheckClickId } from "../../../services/install";
import type { BillingJobDeps } from "../../connector";
import { getStripe } from "./clients";
import type { StripeCredentialEnv } from "./credentials";
import { processStripeEvent } from "./process";

// Stripe's webhook only records a verified event in the shared log (`ingest.ts`); this works the
// recorded events off the `stripe-event` queue, where API reads (line items, customers) may be
// retried.

export async function enqueueStripeEvent(jobs: JobSender, eventId: string): Promise<void> {
  await jobs.send(QUEUES.stripeEvent, { eventId }, { singletonKey: eventId });
}

function stripeEventId(data: unknown): string {
  if (typeof data === "object" && data !== null && "eventId" in data) {
    const { eventId } = data;
    if (typeof eventId === "string") return eventId;
  }
  throw new Error("stripe-event job without an eventId");
}

/** Processes one recorded event, then tells the partner what it earned or lost. */
export async function runStripeEventJob(deps: BillingJobDeps<StripeCredentialEnv>, data: unknown) {
  const eventId = stripeEventId(data);
  const { gateway } = await getStripe({ db: deps.db, env: deps.env });
  const outcome = await processStripeEvent(
    {
      db: deps.db,
      gateway,
      now: deps.now,
      installCheckClickId: installCheckClickId(deps.env.AUTH_SECRET),
    },
    eventId,
  );
  if (outcome.result === "earned" && typeof outcome.entryId === "string") {
    await deps.jobs.send(
      QUEUES.notification,
      { type: "commission_earned", entryId: outcome.entryId },
      { singletonKey: `earned:${outcome.entryId}` },
    );
  }
  if (outcome.result === "reversed" && typeof outcome.entryId === "string") {
    const [event] = await deps.db
      .select({ type: billingEvents.eventType })
      .from(billingEvents)
      .where(eq(billingEvents.id, eventId));
    await deps.jobs.send(
      QUEUES.notification,
      {
        type: "commission_reversed",
        entryId: outcome.entryId,
        reason: event?.type.startsWith("charge.dispute") ? "dispute" : "refund",
      },
      { singletonKey: `reversed:${outcome.entryId}` },
    );
  }
  // The sale event was queued by the ledger kernel in its transaction, as was the notice that the
  // owner's test purchase proved the integration; send it now.
  if (
    outcome.result === "earned" ||
    outcome.result === "reversed" ||
    outcome.result === "voided" ||
    outcome.reason === "install_check"
  ) {
    await deliverWebhooksSoon(deps.db, deps.jobs);
  }
  return outcome;
}

/**
 * Re-enqueues events recorded but never picked up (e.g. the enqueue failed). Failed events are
 * retried by pg-boss and then left for a manual retry from the setup page.
 */
export async function requeueStaleStripeEvents(deps: {
  db: Database;
  jobs: JobSender;
  now: () => Date;
}) {
  const stale = await deps.db
    .select({ id: billingEvents.id })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, "stripe"),
        eq(billingEvents.status, "received"),
        lt(billingEvents.receivedAt, new Date(deps.now().getTime() - 5 * 60 * 1000)),
      ),
    )
    .limit(100);
  for (const event of stale) await enqueueStripeEvent(deps.jobs, event.id);
  return stale.length;
}
