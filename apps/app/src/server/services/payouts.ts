import { buildPayoutBatch, createId, payoutsToCsv } from "@betterrewards/core";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import {
  commissionEntries,
  partners,
  payoutBatches,
  payoutItems,
  payouts,
  programs,
  settings,
} from "../db/schema/index";
import { payeeDetailsByUser } from "./payees";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { enqueueWebhookEvent } from "./webhooks";

/**
 * Builds a payout batch from approved entries not already in a live payout (core
 * buildPayoutBatch: per partner and currency, reversals netted, minimums applied).
 * Payouts are manual: the owner downloads the CSV, pays outside betterrewards, then marks each
 * payout paid. Marking paid sends a signed `payout.confirmed` notification to webhook endpoints.
 *
 * Returns null when nothing is payable.
 */
export async function createPayoutBatch(
  db: Database,
  input: { actorUserId: string | null; now: Date },
): Promise<string | null> {
  return db.transaction(async (tx) => {
    // Serialize batch creation so two runs cannot claim the same entries.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('betterrewards:payout-batch'))`);

    const [config] = await tx.select().from(settings);
    const payable = await tx
      .select({
        id: commissionEntries.id,
        partnerId: commissionEntries.partnerId,
        currency: commissionEntries.currency,
        amount: commissionEntries.amount,
      })
      .from(commissionEntries)
      .leftJoin(payoutItems, eq(payoutItems.entryId, commissionEntries.id))
      .where(and(eq(commissionEntries.state, "approved"), isNull(payoutItems.entryId)))
      .orderBy(asc(commissionEntries.createdAt));

    const plan = buildPayoutBatch({
      entries: payable,
      minimumByCurrency: config?.payoutMinimums ?? {},
    });
    if (plan.payouts.length === 0) return null;

    const batchId = createId("pob");
    await tx.insert(payoutBatches).values({ id: batchId });
    for (const planned of plan.payouts) {
      const payoutId = createId("pay");
      await tx.insert(payouts).values({
        id: payoutId,
        batchId,
        partnerId: planned.partnerId,
        currency: planned.currency,
        amount: planned.amount,
      });
      await tx
        .insert(payoutItems)
        .values(planned.entryIds.map((entryId) => ({ payoutId, entryId })));
    }
    await recordAudit(tx, {
      type: "payout_batch.created",
      actorUserId: input.actorUserId,
      subjectType: "payout_batch",
      subjectId: batchId,
      data: { payouts: plan.payouts.length, carriedOver: plan.carriedOver },
    });
    return batchId;
  });
}

/** CSV for paying a batch by hand, with each partner's payout method (decrypted). */
export async function payoutBatchCsv(
  db: Database,
  batchId: string,
  authSecret: string,
): Promise<string> {
  const rows = await db
    .select({
      payoutId: payouts.id,
      partnerId: payouts.partnerId,
      partnerExternalId: partners.externalId,
      partnerName: partners.name,
      partnerEmail: partners.email,
      userId: partners.userId,
      programName: programs.name,
      currency: payouts.currency,
      amount: payouts.amount,
    })
    .from(payouts)
    .innerJoin(partners, eq(partners.id, payouts.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(payouts.batchId, batchId))
    .orderBy(asc(partners.email), asc(payouts.currency));
  if (rows.length === 0) throw notFound("Payout batch");
  const details = await payeeDetailsByUser(
    db,
    authSecret,
    rows.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  return payoutsToCsv(
    rows.map(({ userId, ...row }) => {
      const payee = userId ? details.get(userId) : undefined;
      return { ...row, payoutMethod: payee?.method ?? null, payoutDetails: payee?.details ?? null };
    }),
  );
}

/**
 * Marks a payout paid: the payout and all its ledger entries move to `paid`, and a signed
 * `payout.confirmed` event is queued for webhook endpoints (keyed by the partner's external id).
 * Returns true when it was newly marked paid (the caller then kicks webhook delivery).
 */
export async function markPayoutPaid(
  db: Database,
  payoutId: string,
  input: { reference: string | null; actorUserId: string | null; now: Date },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).for("update");
    if (!payout) throw notFound("Payout");
    if (payout.status === "paid") return false;
    if (payout.status === "failed") throw new ServiceError("invalid_state", "Payout has failed");

    const items = await tx
      .select({ entryId: payoutItems.entryId })
      .from(payoutItems)
      .where(eq(payoutItems.payoutId, payoutId));
    await tx
      .update(commissionEntries)
      .set({ state: "paid", paidAt: input.now })
      .where(
        and(
          inArray(
            commissionEntries.id,
            items.map((item) => item.entryId),
          ),
          eq(commissionEntries.state, "approved"),
        ),
      );
    await tx
      .update(payouts)
      .set({
        status: "paid",
        reference: input.reference ?? payout.reference,
        paidAt: input.now,
        paidByUserId: input.actorUserId,
      })
      .where(eq(payouts.id, payoutId));
    await completeBatchIfDone(tx, payout.batchId, input.now);
    const [partner] = await tx
      .select({ externalId: partners.externalId })
      .from(partners)
      .where(eq(partners.id, payout.partnerId));
    const reference = input.reference ?? payout.reference;
    await enqueueWebhookEvent(tx, {
      type: "payout.confirmed",
      now: input.now,
      data: {
        payout_id: payout.id,
        batch_id: payout.batchId,
        partner_id: payout.partnerId,
        partner_external_id: partner?.externalId ?? null,
        currency: payout.currency,
        amount: payout.amount,
        reference,
        paid_at: Math.floor(input.now.getTime() / 1000),
      },
    });
    await recordAudit(tx, {
      type: "payout.paid",
      actorUserId: input.actorUserId,
      subjectType: "payout",
      subjectId: payoutId,
      data: { reference: input.reference },
    });
    return true;
  });
}

/** Marks a payout failed and releases its entries (still approved) for a later batch. */
export async function markPayoutFailed(
  db: Database,
  payoutId: string,
  input: { error: string; actorUserId: string | null; now: Date },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).for("update");
    if (!payout) throw notFound("Payout");
    if (payout.status === "paid") throw new ServiceError("invalid_state", "Payout is already paid");
    await tx.delete(payoutItems).where(eq(payoutItems.payoutId, payoutId));
    await tx
      .update(payouts)
      .set({ status: "failed", error: input.error.slice(0, 1000) })
      .where(eq(payouts.id, payoutId));
    await completeBatchIfDone(tx, payout.batchId, input.now);
    await recordAudit(tx, {
      type: "payout.failed",
      actorUserId: input.actorUserId,
      subjectType: "payout",
      subjectId: payoutId,
      data: { error: input.error },
    });
  });
}

async function completeBatchIfDone(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  batchId: string,
  now: Date,
) {
  const [open] = await tx
    .select({ id: payouts.id })
    .from(payouts)
    .where(and(eq(payouts.batchId, batchId), eq(payouts.status, "pending")))
    .limit(1);
  if (!open) {
    await tx
      .update(payoutBatches)
      .set({ status: "completed", completedAt: now })
      .where(eq(payoutBatches.id, batchId));
  }
}
