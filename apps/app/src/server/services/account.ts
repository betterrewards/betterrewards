import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { SecretList } from "../crypto";
import type { Database } from "../db/index";
import {
  clickDaily,
  commissionEntries,
  partners,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  sessions,
  users,
} from "../db/schema/index";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import { recordAudit } from "./audit";
import { emitChange, partnerChanged } from "./change-events";
import { notFound, ServiceError } from "./errors";
import { getPartnerProfile } from "./onboarding";
import { syncPromotionCode } from "./partners";
import { getPayeeDetails } from "./payees";
import { deleteRiskFlagsForAccount } from "./risk";

// What a partner can do with their own account: rename, leave a program, export, delete.

/** The address a deleted account's memberships keep, so the ledger points at no person. */
export const DELETED_EMAIL_DOMAIN = "@deleted.invalid";

async function turnOffCodes(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  partnerIds: string[],
) {
  if (partnerIds.length === 0) return;
  const codes = await db
    .select()
    .from(promotionCodes)
    .where(and(inArray(promotionCodes.partnerId, partnerIds), eq(promotionCodes.active, true)));
  for (const code of codes) {
    if (promotions) await syncPromotionCode(db, promotions, code, false);
    else
      await db.update(promotionCodes).set({ active: false }).where(eq(promotionCodes.id, code.id));
  }
}

export async function renamePartner(db: Database, userId: string, name: string) {
  await db.update(users).set({ name }).where(eq(users.id, userId));
  const renamed = await db
    .update(partners)
    .set({ name })
    .where(eq(partners.userId, userId))
    .returning({ id: partners.id, programId: partners.programId });
  for (const partner of renamed) await emitChange(db, partnerChanged(partner));
  await recordAudit(db, {
    type: "partner.renamed",
    actorUserId: userId,
    subjectType: "user",
    subjectId: userId,
  });
}

/**
 * Leaves a program. New attribution stops and codes turn off. An approved partner keeps earning
 * on customers already referred and is still paid what they earned.
 */
export async function leaveProgram(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  userId: string,
  programId: string,
  now = new Date(),
) {
  const [partner] = await db
    .select()
    .from(partners)
    .where(and(eq(partners.userId, userId), eq(partners.programId, programId)));
  if (!partner) throw notFound("Membership");
  if (partner.leftAt) return;
  await db
    .update(partners)
    .set({
      status:
        partner.status === "approved" || partner.status === "suspended" ? "suspended" : "rejected",
      leftAt: now,
      requestedCode: null,
      statusChangedAt: now,
    })
    .where(eq(partners.id, partner.id));
  await turnOffCodes(db, promotions, [partner.id]);
  await recordAudit(db, {
    type: "partner.left",
    actorUserId: userId,
    subjectType: "partner",
    subjectId: partner.id,
  });
  await emitChange(db, partnerChanged(partner), now);
}

/** Everything held about the account, for the partner to download. */
export async function exportAccountData(db: Database, authSecret: SecretList, userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw notFound("Account");
  const memberships = await db
    .select({
      id: partners.id,
      program: programs.name,
      status: partners.status,
      name: partners.name,
      email: partners.email,
      applicationNote: partners.applicationNote,
      termsAcceptedAt: partners.termsAcceptedAt,
      leftAt: partners.leftAt,
      joinedAt: partners.createdAt,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.userId, userId));
  const ids = memberships.map((row) => row.id);
  const [commissions, payoutRows, codes, clickCount, payee, profile] = await Promise.all([
    ids.length
      ? db
          .select({
            partnerId: commissionEntries.partnerId,
            kind: commissionEntries.kind,
            state: commissionEntries.state,
            amount: commissionEntries.amount,
            currency: commissionEntries.currency,
            createdAt: commissionEntries.createdAt,
          })
          .from(commissionEntries)
          .where(inArray(commissionEntries.partnerId, ids))
          .orderBy(desc(commissionEntries.createdAt))
      : [],
    ids.length
      ? db
          .select({
            partnerId: payouts.partnerId,
            amount: payouts.amount,
            currency: payouts.currency,
            status: payouts.status,
            reference: payouts.reference,
            paidAt: payouts.paidAt,
          })
          .from(payouts)
          .where(inArray(payouts.partnerId, ids))
      : [],
    ids.length
      ? db
          .select({ partnerId: referralCodes.partnerId, code: referralCodes.code })
          .from(referralCodes)
          .where(inArray(referralCodes.partnerId, ids))
      : [],
    ids.length
      ? db
          .select({ n: sql<number>`coalesce(sum(${clickDaily.clicks}), 0)::int` })
          .from(clickDaily)
          .where(inArray(clickDaily.partnerId, ids))
      : [],
    getPayeeDetails(db, authSecret, userId),
    getPartnerProfile(db, userId),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    account: { email: user.email, name: user.name, createdAt: user.createdAt },
    profile,
    memberships,
    referralCodes: codes,
    clicks: clickCount[0]?.n ?? 0,
    commissions,
    payouts: payoutRows,
    payoutMethod: payee
      ? {
          method: payee.method,
          details: payee.details,
          legalName: payee.legalName,
          taxId: payee.taxId,
        }
      : null,
  };
}

/**
 * Deletes the account. Personal data is removed; the ledger stays, because the owner must keep
 * financial records, but it no longer points to a person. Blocked while money is still owed, so
 * nobody loses a balance by accident.
 */
export async function deleteAccount(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  userId: string,
  now = new Date(),
) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw notFound("Account");
  if (user.role !== "partner") {
    throw new ServiceError("staff_account", "Remove this account from the team first");
  }
  const memberships = await db.select().from(partners).where(eq(partners.userId, userId));
  const ids = memberships.map((row) => row.id);
  if (ids.length > 0) {
    const [owed] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(commissionEntries)
      .where(
        and(
          inArray(commissionEntries.partnerId, ids),
          inArray(commissionEntries.state, ["pending", "approved"]),
        ),
      );
    if ((owed?.count ?? 0) > 0) {
      throw new ServiceError(
        "balance_remaining",
        "You still have unpaid commissions. Delete your account once they are paid.",
      );
    }
  }
  await turnOffCodes(db, promotions, ids);
  await db.transaction(async (tx) => {
    for (const partner of memberships) {
      await tx
        .update(partners)
        .set({
          userId: null,
          name: "Deleted partner",
          email: `deleted-${partner.id}${DELETED_EMAIL_DOMAIN}`,
          status: "rejected",
          statusReason: null,
          applicationNote: null,
          requestedCode: null,
          source: null,
          sourceRef: null,
          sourceAttributes: null,
          leftAt: partner.leftAt ?? now,
          statusChangedAt: now,
        })
        .where(eq(partners.id, partner.id));
      await emitChange(tx, partnerChanged(partner), now);
    }
    if (ids.length > 0) {
      await tx
        .update(referralCodes)
        .set({ disabledAt: now })
        .where(and(inArray(referralCodes.partnerId, ids), isNull(referralCodes.disabledAt)));
    }
    // The partner rows stay (the ledger needs them), so their risk hints are deleted by hand,
    // along with other partners' shared-payout hints naming this account.
    await deleteRiskFlagsForAccount(tx, { partnerIds: ids, userId });
    await recordAudit(tx, {
      type: "account.deleted",
      subjectType: "partner",
      ...(ids[0] ? { subjectId: ids[0] } : {}),
      data: { memberships: ids.length },
    });
    await tx.delete(users).where(eq(users.id, userId));
  });
}

/** Stores the language the person uses the app in, so their emails follow it. Writes only on change. */
export async function rememberUserLocale(db: Database, userId: string, locale: "en" | "zh") {
  await db
    .update(users)
    .set({ locale })
    .where(and(eq(users.id, userId), sql`${users.locale} is distinct from ${locale}`));
}

/**
 * Deletes expired sessions (run by maintenance). better-auth removes an expired session only when
 * its cookie comes back, so a browser that never returns would keep its row for good.
 */
export async function pruneExpiredSessions(db: Database, now = new Date()): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
}
