import { expectedPayoutDate } from "@betterrewards/core";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { commissionEntries, payouts } from "../db/schema/index";

/** What a partner sees of a payout's error: while it is submitted, the note is for the owner. */
export const partnerPayoutError = sql<
  string | null
>`case when ${payouts.status} = 'submitted' then null else ${payouts.error} end`;

/**
 * When a partner's money still in hold will actually be paid: the commissions clearing first,
 * the day they become payable, and the payout they land in. Partners otherwise only see the
 * next payout date, which is wrong for money that clears after it.
 */
export type UpcomingPayout = {
  currency: string;
  /** Pending commissions (net of pending reversals) that clear before that payout. */
  amount: number;
  /** When the first of them becomes payable. */
  payableOn: Date;
  /** The payout they land in; null when the owner pays on no fixed day. */
  paidOn: Date | null;
  /** Payable balance plus this amount stays below the payout minimum. */
  belowMinimum: boolean;
  minimum: number;
};

/** What can go into the next payout, per currency: approved, less what a payout already holds. */
export function payableByCurrency(
  balances: readonly { currency: string; approved: number }[],
  existing: readonly { currency: string; amount: number; status: string }[],
): Record<string, number> {
  const processing = new Map<string, number>();
  for (const payout of existing) {
    if (payout.status !== "pending" && payout.status !== "submitted") continue;
    processing.set(payout.currency, (processing.get(payout.currency) ?? 0) + payout.amount);
  }
  return Object.fromEntries(
    balances.map((balance) => [
      balance.currency,
      Math.max(0, balance.approved - (processing.get(balance.currency) ?? 0)),
    ]),
  );
}

export async function upcomingPayout(
  db: Database,
  input: {
    partnerId: string;
    payoutDay: number | null;
    payoutMinimums: Record<string, number>;
    /** Already payable, per currency. */
    payable: Record<string, number>;
  },
): Promise<UpcomingPayout | null> {
  const pending = await db
    .select({
      kind: commissionEntries.kind,
      amount: commissionEntries.amount,
      currency: commissionEntries.currency,
      availableAt: commissionEntries.availableAt,
    })
    .from(commissionEntries)
    .where(
      and(eq(commissionEntries.partnerId, input.partnerId), eq(commissionEntries.state, "pending")),
    );
  const earnings = pending.filter((row) => row.kind === "earning" && row.amount > 0);
  if (earnings.length === 0) return null;
  const first = earnings.reduce((a, b) => (b.availableAt < a.availableAt ? b : a));
  const currency = first.currency;
  const paidOn = input.payoutDay ? expectedPayoutDate(input.payoutDay, first.availableAt) : null;
  // Everything that lands in that payout (all of it when there is no fixed day).
  // Comparing via expectedPayoutDate guarantees UTC-day parity with the batch schedule,
  // including entries clearing on the day before payoutDay after 00:00 UTC.
  const amount = pending
    .filter(
      (row) =>
        row.currency === currency &&
        (!paidOn ||
          !input.payoutDay ||
          expectedPayoutDate(input.payoutDay, row.availableAt).getTime() <= paidOn.getTime()),
    )
    .reduce((sum, row) => sum + row.amount, 0);
  if (amount <= 0) return null;
  const minimum = input.payoutMinimums[currency] ?? 0;
  return {
    currency,
    amount,
    payableOn: first.availableAt,
    paidOn,
    belowMinimum: (input.payable[currency] ?? 0) + amount < minimum,
    minimum,
  };
}
