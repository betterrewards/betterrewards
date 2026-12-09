import { asc, eq } from "drizzle-orm";
import type { Database } from "~/server/db/index";
import { commissionEntries, referrals } from "~/server/db/schema/index";

/**
 * Reads the ledger the way the product exposes it — one normalized row per commission
 * entry, oldest first — so integration tests assert on the observable effect of a webhook
 * or service call instead of re-deriving it from internal tables and return shapes.
 */
export type LedgerRow = {
  id: string;
  kind: string;
  amount: number;
  currency: string;
  state: string;
  voidReason: string | null;
  paymentKey: string | null;
  reversesEntryId: string | null;
  availableAt: Date;
};

export async function ledgerOf(
  db: Database,
  filter: { partnerId?: string; customerKey?: string } = {},
): Promise<LedgerRow[]> {
  const query = db
    .select({
      id: commissionEntries.id,
      kind: commissionEntries.kind,
      amount: commissionEntries.amount,
      currency: commissionEntries.currency,
      state: commissionEntries.state,
      voidReason: commissionEntries.voidReason,
      paymentKey: commissionEntries.paymentKey,
      reversesEntryId: commissionEntries.reversesEntryId,
      availableAt: commissionEntries.availableAt,
      partnerId: commissionEntries.partnerId,
      customerKey: referrals.customerKey,
    })
    .from(commissionEntries)
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .orderBy(asc(commissionEntries.createdAt), asc(commissionEntries.id));

  const rows = filter.customerKey
    ? await query.where(eq(referrals.customerKey, filter.customerKey))
    : filter.partnerId
      ? await query.where(eq(commissionEntries.partnerId, filter.partnerId))
      : await query;
  return rows.map(({ partnerId: _partnerId, customerKey: _customerKey, ...row }) => row);
}
