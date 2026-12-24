import { createId, isProgramOpen, nextPayoutDate } from "@betterrewards/core";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { partners, payouts, programs, users } from "../db/schema/index";
import { DELETED_EMAIL_DOMAIN } from "./account";
import { balances } from "./ledger";
import { notFound, ServiceError } from "./errors";
import { partnerPayoutError, payableByCurrency, upcomingPayout } from "./payout-timeline";
import { readSettings } from "./settings";

// What a partner console outside this app needs of one membership, for the Admin API
// (server/api/partners.ts): the reads and changes the built-in portal offers its own session.

export type Membership = {
  partner: typeof partners.$inferSelect;
  program: typeof programs.$inferSelect;
  /** Approved, or suspended with earnings from before: has links, commissions and payouts. */
  earning: boolean;
  programOpen: boolean;
};

export async function findMembership(
  db: Database,
  partnerId: string,
  now = new Date(),
): Promise<Membership> {
  const [row] = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  if (!row) throw notFound("Partner");
  return {
    ...row,
    earning: row.partner.status === "approved" || row.partner.status === "suspended",
    programOpen: isProgramOpen({ status: row.program.status, endsAt: row.program.endsAt }, now),
  };
}

/**
 * The user account behind a membership. Someone who applied through the API may never have signed
 * in here, so there may be none yet: it is created, as signing in would, and takes every
 * membership of that address. The API's caller vouches for the address (it acts for a person it
 * signed in), so it counts as verified and a later single sign-on finds this account.
 */
export async function partnerAccountId(db: Database, partnerId: string): Promise<string> {
  const { partner } = await findMembership(db, partnerId);
  if (partner.userId) return partner.userId;
  if (partner.email.endsWith(DELETED_EMAIL_DOMAIN)) throw notFound("Account");
  const email = partner.email.toLowerCase();
  return db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({ id: createId("usr"), email, name: partner.name, emailVerified: true })
      .onConflictDoNothing();
    const [account] = await tx
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`);
    if (!account) throw notFound("Account");
    if (account.role !== "partner") {
      throw new ServiceError("staff_email", "This email belongs to the instance's team", 409);
    }
    await tx
      .update(partners)
      .set({ userId: account.id })
      .where(and(isNull(partners.userId), sql`lower(${partners.email}) = ${email}`));
    return account.id;
  });
}

/** One membership's balances and payouts, and when the money still owed will be paid. */
export async function membershipPayouts(db: Database, partnerId: string, now = new Date()) {
  const [rows, totals, settings] = await Promise.all([
    db
      .select({
        id: payouts.id,
        currency: payouts.currency,
        amount: payouts.amount,
        status: payouts.status,
        reference: payouts.reference,
        error: partnerPayoutError,
        paidAt: payouts.paidAt,
        createdAt: payouts.createdAt,
      })
      .from(payouts)
      .where(eq(payouts.partnerId, partnerId))
      .orderBy(desc(payouts.createdAt))
      .limit(100),
    balances(db, partnerId),
    readSettings(db),
  ]);
  const payoutDay = settings?.payoutDay ?? null;
  const payoutMinimums = settings?.payoutMinimums ?? {};
  const payable = payableByCurrency(totals, rows);
  const upcoming = await upcomingPayout(db, {
    partnerId,
    payoutDay,
    payoutMinimums,
    payable,
  });
  return {
    balances: totals.map(({ currency, pending, approved, paid }) => ({
      currency,
      payable: payable[currency] ?? 0,
      inPayout: approved - (payable[currency] ?? 0),
      onHold: pending,
      paid,
      minimum: payoutMinimums[currency] ?? 0,
    })),
    payouts: rows,
    nextPayoutOn: payoutDay ? nextPayoutDate(payoutDay, now).toISOString().slice(0, 10) : null,
    upcoming,
  };
}
