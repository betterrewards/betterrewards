import { buildPayoutBatch, createId, paypalPayoutsCsv, payoutsToCsv } from "@betterrewards/core";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SecretList } from "../crypto";
import type { Database, Executor } from "../db/index";
import {
  commissionEntries,
  partners,
  payeeDetails,
  payoutBatches,
  payoutItems,
  payouts,
  programs,
  settings,
} from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { payeeDetailsByUser } from "./payees";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { enqueueWebhookEvent } from "./webhooks";

/** Approved entries not already in a live payout. */
function payableEntries(db: Executor) {
  return db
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
}

/**
 * Partners the owner has a way to pay: they gave a payout method, or the owner's own system
 * identifies them (external id) and handles the payment.
 */
async function payableMembers(db: Executor, partnerIds: string[]) {
  if (partnerIds.length === 0) return new Map<string, string | null>();
  const rows = await db
    .select({
      id: partners.id,
      externalId: partners.externalId,
      method: payeeDetails.method,
    })
    .from(partners)
    .leftJoin(payeeDetails, eq(payeeDetails.userId, partners.userId))
    .where(inArray(partners.id, partnerIds));
  return new Map(
    rows
      .filter((row) => row.method !== null || row.externalId !== null)
      .map((row) => [row.id, row.method]),
  );
}

/** What the next batch would contain, and who is held back and why. */
export async function payoutPreview(db: Database) {
  const [config] = await db.select().from(settings);
  const entries = await payableEntries(db);
  const plan = buildPayoutBatch({
    entries,
    minimumByCurrency: config?.payoutMinimums ?? {},
  });
  const partnerIds = [...new Set(entries.map((entry) => entry.partnerId))];
  const payable = await payableMembers(db, partnerIds);
  const people = partnerIds.length
    ? await db
        .select({
          id: partners.id,
          userId: partners.userId,
          name: partners.name,
          email: partners.email,
          programName: programs.name,
        })
        .from(partners)
        .innerJoin(programs, eq(programs.id, partners.programId))
        .where(inArray(partners.id, partnerIds))
    : [];
  const person = new Map(people.map((row) => [row.id, row]));
  const describe = (row: { partnerId: string; currency: string; amount: number }) => ({
    partnerId: row.partnerId,
    userId: person.get(row.partnerId)?.userId ?? null,
    name: person.get(row.partnerId)?.name ?? "",
    email: person.get(row.partnerId)?.email ?? "",
    programName: person.get(row.partnerId)?.programName ?? "",
    currency: row.currency,
    amount: row.amount,
    method: payable.get(row.partnerId) ?? null,
  });
  return {
    ready: plan.payouts.filter((row) => payable.has(row.partnerId)).map(describe),
    missingMethod: plan.payouts.filter((row) => !payable.has(row.partnerId)).map(describe),
    belowMinimum: plan.carriedOver.filter((row) => row.reason === "below_minimum").map(describe),
    payoutDay: config?.payoutDay ?? null,
  };
}

/** Tells partners held out of a batch that a payout method is all they need. */
export async function queueMissingMethodEmails(
  db: Database,
  jobs: JobSender,
  now: Date,
  options?: { partnerId?: string; manual?: boolean },
): Promise<number> {
  const { missingMethod } = await payoutPreview(db);
  const targets = options?.partnerId
    ? missingMethod.filter((row) => row.partnerId === options.partnerId)
    : missingMethod;
  const period = options?.manual ? now.toISOString().slice(0, 10) : now.toISOString().slice(0, 7);
  for (const row of targets) {
    await jobs.send(
      QUEUES.notification,
      {
        type: "payout_method_needed",
        partnerId: row.partnerId,
        currency: row.currency,
        amount: row.amount,
      },
      { singletonKey: `payout-method:${row.partnerId}:${row.currency}:${period}` },
    );
  }
  return targets.length;
}

/**
 * Builds a payout batch from approved entries not already in a live payout (core
 * buildPayoutBatch: per partner and currency, reversals netted, minimums applied).
 * Payouts are manual: the owner downloads the CSV, pays outside betterrewards, then marks each
 * payout paid. Marking paid sends a signed `payout.confirmed` notification to webhook endpoints.
 *
 * Partners with no way to be paid stay out of the batch; their balance waits for them.
 * Returns null when nothing is payable.
 */
export async function createPayoutBatch(
  db: Database,
  input: {
    actorUserId: string | null;
    now: Date;
    /**
     * Pays just this partner, even below the minimum payout: the owner's call ("pay anyway"),
     * e.g. a creator who is leaving or a first payout to build trust.
     */
    onlyPartnerId?: string;
  },
): Promise<string | null> {
  return db.transaction(async (tx) => {
    // Serialize batch creation so two runs cannot claim the same entries.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('betterrewards:payout-batch'))`);

    const [config] = await tx.select().from(settings);
    const entries = await payableEntries(tx);
    const canBePaid = await payableMembers(tx, [
      ...new Set(entries.map((entry) => entry.partnerId)),
    ]);
    const plan = buildPayoutBatch({
      entries: entries.filter(
        (entry) =>
          canBePaid.has(entry.partnerId) &&
          (!input.onlyPartnerId || entry.partnerId === input.onlyPartnerId),
      ),
      minimumByCurrency: input.onlyPartnerId ? {} : (config?.payoutMinimums ?? {}),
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
      data: {
        payouts: plan.payouts.length,
        carriedOver: plan.carriedOver,
        ...(input.onlyPartnerId ? { onlyPartnerId: input.onlyPartnerId, belowMinimum: true } : {}),
      },
    });
    return batchId;
  });
}

/** CSV for paying a batch by hand, with each partner's payout method (decrypted). */
export async function payoutBatchCsv(
  db: Database,
  batchId: string,
  authSecret: SecretList,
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
      return {
        ...row,
        payoutMethod: payee?.method ?? null,
        payoutDetails: payee?.details ?? null,
        legalName: payee?.legalName ?? null,
        taxId: payee?.taxId ?? null,
      };
    }),
  );
}

/**
 * PayPal Payouts upload file for one currency of a batch: the still-pending payouts of partners
 * who chose PayPal. Others (another method, no PayPal email in their details) are counted in
 * `skipped` so the owner pays them another way.
 */
export async function payoutBatchPaypalCsv(
  db: Database,
  input: { batchId: string; currency: string; authSecret: SecretList },
): Promise<{ csv: string; rows: number; skipped: number }> {
  const currency = input.currency.toLowerCase();
  const rows = await db
    .select({
      payoutId: payouts.id,
      userId: partners.userId,
      programName: programs.name,
      currency: payouts.currency,
      amount: payouts.amount,
    })
    .from(payouts)
    .innerJoin(partners, eq(partners.id, payouts.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        eq(payouts.batchId, input.batchId),
        eq(payouts.currency, currency),
        eq(payouts.status, "pending"),
      ),
    )
    .orderBy(asc(partners.email));
  if (rows.length === 0) throw notFound("Payout batch");
  const [config] = await db.select({ businessName: settings.businessName }).from(settings);
  const details = await payeeDetailsByUser(
    db,
    input.authSecret,
    rows.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  const paypal = rows.flatMap((row) => {
    const payee = row.userId ? details.get(row.userId) : undefined;
    if (payee?.method !== "paypal" || !payee.details) return [];
    const from = config?.businessName || row.programName;
    return [
      {
        payoutId: row.payoutId,
        payoutDetails: payee.details,
        currency: row.currency,
        amount: row.amount,
        note: `${from} partner commissions (${row.programName})`,
      },
    ];
  });
  const { csv, skipped } = paypalPayoutsCsv(currency, paypal);
  return {
    csv,
    rows: paypal.length - skipped.length,
    skipped: rows.length - paypal.length + skipped.length,
  };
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

/** Marks every pending payout of a batch paid, with one reference. Returns the ids paid. */
export async function markBatchPaid(
  db: Database,
  batchId: string,
  input: { reference: string | null; actorUserId: string | null; now: Date },
): Promise<string[]> {
  const pending = await db
    .select({ id: payouts.id })
    .from(payouts)
    .where(and(eq(payouts.batchId, batchId), eq(payouts.status, "pending")));
  const paid: string[] = [];
  for (const payout of pending) {
    if (await markPayoutPaid(db, payout.id, input)) paid.push(payout.id);
  }
  return paid;
}

async function completeBatchIfDone(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  batchId: string,
  now: Date,
) {
  const [open] = await tx
    .select({ id: payouts.id })
    .from(payouts)
    .where(and(eq(payouts.batchId, batchId), inArray(payouts.status, ["pending", "submitted"])))
    .limit(1);
  if (!open) {
    await tx
      .update(payoutBatches)
      .set({ status: "completed", completedAt: now })
      .where(eq(payoutBatches.id, batchId));
  }
}
