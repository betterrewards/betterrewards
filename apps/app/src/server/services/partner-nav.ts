import { isProgramOpen } from "@betterrewards/core";
import { and, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { payouts, programs, settings } from "../db/schema/index";
import { balances } from "./ledger";
import { partnersForUser } from "./queries";

// Badges in the partner portal's sidebar, the partner-side counterpart of the admin's
// pending-partner and payout badges.

export type PayableBalance = {
  currency: string;
  /** Approved commission, in minor units. */
  approved: number;
  /** Part of it already in a pending or submitted payout. */
  processing: number;
};

/** True when, in some currency, the payable balance is above zero and reaches the minimum. */
export function isPayoutReady(rows: PayableBalance[], minimums: Record<string, number>): boolean {
  return rows.some((row) => {
    const payable = Math.max(0, row.approved - row.processing);
    return payable > 0 && payable >= (minimums[row.currency] ?? 0);
  });
}

export async function partnerNavCounts(db: Database, userId: string, now = new Date()) {
  const memberships = await partnersForUser(db, userId);
  const paying = memberships.filter(
    (row) => row.partner.status === "approved" || row.partner.status === "suspended",
  );
  const partnerIds = paying.map((row) => row.partner.id);
  const [allPrograms, [config], processingRows, balanceRows] = await Promise.all([
    db.select({ id: programs.id, status: programs.status, endsAt: programs.endsAt }).from(programs),
    db.select({ payoutMinimums: settings.payoutMinimums }).from(settings),
    partnerIds.length
      ? db
          .select({
            partnerId: payouts.partnerId,
            currency: payouts.currency,
            amount: sql<number>`coalesce(sum(${payouts.amount}), 0)::bigint`.mapWith(Number),
          })
          .from(payouts)
          .where(
            and(
              inArray(payouts.partnerId, partnerIds),
              inArray(payouts.status, ["pending", "submitted"]),
            ),
          )
          .groupBy(payouts.partnerId, payouts.currency)
      : Promise.resolve([]),
    Promise.all(partnerIds.map((id) => balances(db, id))),
  ]);
  const minimums = config?.payoutMinimums ?? {};
  const processing = new Map(
    processingRows.map((row) => [`${row.partnerId}:${row.currency}`, row.amount]),
  );
  const readyPayouts = partnerIds.filter((partnerId, index) =>
    isPayoutReady(
      (balanceRows[index] ?? []).map((balance) => ({
        currency: balance.currency,
        approved: balance.approved,
        processing: processing.get(`${partnerId}:${balance.currency}`) ?? 0,
      })),
      minimums,
    ),
  ).length;
  const joined = new Set(memberships.map((row) => row.program.id));
  const openPrograms = allPrograms.filter(
    (program) => !joined.has(program.id) && isProgramOpen(program, now),
  ).length;
  return { readyPayouts, openPrograms };
}
