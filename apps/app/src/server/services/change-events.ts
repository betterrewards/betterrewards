import type { ChangeEvent } from "@betterrewards/core";
import { and, eq, lte } from "drizzle-orm";
import type { Database, Executor } from "../db/index";
import { webhookDeliveries } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { enqueueWebhookEvent } from "./webhooks";

// Change notices for whoever reads the Admin API (server/api): a webhook with the id of what
// changed, never its content. Readers fetch the current state, so a late or repeated notice is
// harmless, and `updated_since` on the API catches anything a lost notice missed.

/** Queues `event` for every subscribed endpoint; returns how many deliveries were queued. */
export function emitChange(db: Executor, event: ChangeEvent, now = new Date()): Promise<number> {
  return enqueueWebhookEvent(db, { type: event.type, data: event.data, now });
}

export const partnerChanged = (partner: { id: string; programId: string }): ChangeEvent => ({
  type: "partner.updated",
  data: { partner_id: partner.id, program_id: partner.programId },
});

export const programChanged = (programId: string): ChangeEvent => ({
  type: "program.updated",
  data: { program_id: programId },
});

export const instanceChanged: ChangeEvent = { type: "instance.updated", data: {} };

/**
 * After a change: sends webhooks that are due now instead of at the next scheduled delivery.
 * Queues the delivery job only when something is waiting, so instances without endpoints never
 * start one.
 */
export async function deliverWebhooksSoon(db: Database, jobs: JobSender): Promise<void> {
  const [due] = await db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.status, "pending"),
        lte(webhookDeliveries.nextAttemptAt, new Date()),
      ),
    )
    .limit(1);
  if (due) await jobs.send(QUEUES.webhookDelivery, {}, { singletonKey: "webhook-delivery" });
}

/** A change to the instance as a whole (Settings, branding, a provider connection). */
export async function announceInstanceChange(db: Database, jobs: JobSender): Promise<void> {
  if ((await emitChange(db, instanceChanged)) > 0) await deliverWebhooksSoon(db, jobs);
}

/** A program was created, edited, archived or ended. */
export async function announceProgramChange(
  db: Database,
  jobs: JobSender,
  programId: string,
): Promise<void> {
  if ((await emitChange(db, programChanged(programId))) > 0) await deliverWebhooksSoon(db, jobs);
}
