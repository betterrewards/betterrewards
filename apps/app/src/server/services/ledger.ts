import { and, eq, lte, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { commissionEntries } from "../db/schema/index";
import { keyedRequestSlot, oncePerRequestFor } from "../request-cache";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";

/**
 * An earning that is not reversed in full. Refunds and disputes append reversals rather than
 * voiding (they can still be undone), so a sale they reverse in full stops counting as revenue
 * and as a conversion this way, as a voided one does.
 */
export const notFullyReversed = sql`(${commissionEntries.amount} + coalesce((select sum(r.amount) from ${commissionEntries} r where r.reverses_entry_id = ${commissionEntries.id} and r.state <> 'void'), 0)) > 0`;

/**
 * Approves pending entries whose hold period has elapsed (core's selectDueForApproval rule,
 * as one set-based UPDATE). Reversals share their earning's availableAt, so both are approved
 * together. The database trigger stamps approved_at and logs each transition.
 */
export async function approveDueEntries(db: Database, now: Date): Promise<number> {
  return (await approveDue(db, now)).length;
}

/** Approves what is due and says which partner each approved entry belongs to. */
export async function approveDue(db: Database, now: Date) {
  return db
    .update(commissionEntries)
    .set({ state: "approved" })
    .where(and(eq(commissionEntries.state, "pending"), lte(commissionEntries.availableAt, now)))
    .returning({ id: commissionEntries.id, partnerId: commissionEntries.partnerId });
}

/**
 * The owner approves a pending earning before its hold ends (a trusted partner, a refund window
 * that has passed in practice). It becomes payable now; a later refund no longer reverses it,
 * which is why the audit log records who did it.
 */
export async function approveEntryNow(
  db: Database,
  entryId: string,
  actorUserId: string,
): Promise<{ partnerId: string }> {
  const [entry] = await db
    .select()
    .from(commissionEntries)
    .where(eq(commissionEntries.id, entryId));
  if (!entry) throw notFound("Entry");
  if (entry.state !== "pending" || entry.kind !== "earning") {
    throw new ServiceError("invalid_state", "Only a pending earning can be approved early");
  }
  await db.transaction(async (tx) => {
    await tx
      .update(commissionEntries)
      .set({ state: "approved" })
      .where(and(eq(commissionEntries.id, entryId), eq(commissionEntries.state, "pending")));
    // A refund already recorded against it moves with it: approving the earning alone would
    // make money payable that the customer got back.
    await tx
      .update(commissionEntries)
      .set({ state: "approved" })
      .where(
        and(eq(commissionEntries.reversesEntryId, entryId), eq(commissionEntries.state, "pending")),
      );
    await recordAudit(tx, {
      type: "commission.approved_early",
      actorUserId,
      subjectType: "commission_entry",
      subjectId: entryId,
      data: { amount: entry.amount, currency: entry.currency, holdEndedAt: entry.availableAt },
    });
  });
  return { partnerId: entry.partnerId };
}

/**
 * Manual void of an approved entry (e.g. confirmed fraud). Refunds never do this (Q4).
 * Pending entries can be voided too; paid entries cannot (the money has moved).
 */
export async function voidEntry(
  db: Database,
  entryId: string,
  reason: string,
  actorUserId: string,
): Promise<void> {
  const [entry] = await db
    .select()
    .from(commissionEntries)
    .where(eq(commissionEntries.id, entryId));
  if (!entry) throw notFound("Entry");
  if (entry.state !== "pending" && entry.state !== "approved") {
    throw new ServiceError("invalid_state", `A ${entry.state} entry cannot be voided`);
  }
  const [inPayout] = await db
    .execute<{ one: number }>(
      sql`select 1 as one from payout_items i join payouts p on p.id = i.payout_id
        where i.entry_id = ${entryId} and p.status <> 'failed' limit 1`,
    )
    .then((result) => result.rows);
  if (inPayout) {
    throw new ServiceError("in_payout", "This entry is part of a payout; fail the payout first");
  }
  await db.transaction(async (tx) => {
    await tx
      .update(commissionEntries)
      .set({ state: "void", voidReason: reason.slice(0, 500) || "manual" })
      .where(eq(commissionEntries.id, entryId));
    await recordAudit(tx, {
      type: "entry.voided",
      actorUserId,
      subjectType: "commission_entry",
      subjectId: entryId,
      data: { reason },
    });
  });
}

export type Balance = {
  currency: string;
  pending: number;
  approved: number;
  paid: number;
};

/** Per-currency totals by state, for one partner or all partners. Void entries are excluded. */
export function balances(db: Database, partnerId?: string): Promise<Balance[]> {
  // One partner's: once per page load (the portal's sidebar and overview both show them).
  return partnerId
    ? oncePerRequestFor(partnerBalancesSlot, partnerId, () => loadBalances(db, partnerId))
    : loadBalances(db);
}

const partnerBalancesSlot = keyedRequestSlot<Balance[]>();

async function loadBalances(db: Database, partnerId?: string): Promise<Balance[]> {
  const rows = await db
    .select({
      currency: commissionEntries.currency,
      pending:
        sql<number>`coalesce(sum(${commissionEntries.amount}) filter (where ${commissionEntries.state} = 'pending'), 0)::bigint`.mapWith(
          Number,
        ),
      approved:
        sql<number>`coalesce(sum(${commissionEntries.amount}) filter (where ${commissionEntries.state} = 'approved'), 0)::bigint`.mapWith(
          Number,
        ),
      paid: sql<number>`coalesce(sum(${commissionEntries.amount}) filter (where ${commissionEntries.state} = 'paid'), 0)::bigint`.mapWith(
        Number,
      ),
    })
    .from(commissionEntries)
    .where(partnerId ? eq(commissionEntries.partnerId, partnerId) : undefined)
    .groupBy(commissionEntries.currency)
    .orderBy(commissionEntries.currency);
  return rows;
}
