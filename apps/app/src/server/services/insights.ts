import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../db/index";
import {
  auditEvents,
  clickDaily,
  commissionEntries,
  commissionEntryItems,
  partners,
  programs,
  referrals,
  webProducts,
  users,
} from "../db/schema/index";
import { countActivePrograms, partnerStatusCounts } from "./queries";

// Read models for the conversions list, the audit log and the setup checklists.

/** Paid conversions with what was sold. Customers appear only as their Stripe id. */
export async function listConversions(
  db: Database,
  input: {
    programId?: string;
    state?: (typeof commissionEntries.state.enumValues)[number];
    limit?: number;
  },
) {
  const rows = await db
    .select({
      id: commissionEntries.id,
      createdAt: commissionEntries.createdAt,
      state: commissionEntries.state,
      currency: commissionEntries.currency,
      commission: commissionEntries.amount,
      revenue: commissionEntries.commissionableRevenue,
      test: commissionEntries.test,
      partnerId: partners.id,
      partnerName: partners.name,
      programName: programs.name,
      customerId: referrals.customerKey,
      source: referrals.source,
    })
    .from(commissionEntries)
    .innerJoin(partners, eq(partners.id, commissionEntries.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .where(
      and(
        eq(commissionEntries.kind, "earning"),
        input.programId ? eq(partners.programId, input.programId) : undefined,
        input.state ? eq(commissionEntries.state, input.state) : undefined,
      ),
    )
    .orderBy(desc(commissionEntries.createdAt))
    .limit(input.limit ?? 200);
  const items = rows.length
    ? await db
        .select({
          entryId: commissionEntryItems.entryId,
          position: commissionEntryItems.position,
          productId: commissionEntryItems.productId,
          productName: webProducts.name,
          amount: commissionEntryItems.amount,
          eligible: commissionEntryItems.eligible,
        })
        .from(commissionEntryItems)
        .leftJoin(webProducts, eq(webProducts.id, commissionEntryItems.productId))
        .where(
          inArray(
            commissionEntryItems.entryId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(commissionEntryItems.position)
    : [];
  return rows.map((row) => ({
    ...row,
    items: items
      .filter((item) => item.entryId === row.id)
      .map((item) => ({
        name: item.productName ?? item.productId,
        amount: item.amount,
        eligible: item.eligible,
      })),
  }));
}

const subjectUsers = alias(users, "subject_users");

/**
 * Who did what, newest first. `data` is rendered as text in the log. Partners, programs and
 * users are named when they still exist, so the log reads "Pat Partner" instead of an id.
 */
export async function listAuditEvents(db: Database, input: { type?: string; limit?: number }) {
  const [rows, types] = await Promise.all([
    db
      .select({
        id: auditEvents.id,
        type: auditEvents.type,
        actorEmail: users.email,
        subjectType: auditEvents.subjectType,
        subjectId: auditEvents.subjectId,
        subjectName: sql<
          string | null
        >`coalesce(${partners.name}, ${programs.name}, ${subjectUsers.email})`,
        data: sql<string | null>`${auditEvents.data}::text`,
        createdAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorUserId))
      .leftJoin(
        partners,
        and(eq(auditEvents.subjectType, "partner"), eq(partners.id, auditEvents.subjectId)),
      )
      .leftJoin(
        programs,
        and(eq(auditEvents.subjectType, "program"), eq(programs.id, auditEvents.subjectId)),
      )
      .leftJoin(
        subjectUsers,
        and(eq(auditEvents.subjectType, "user"), eq(subjectUsers.id, auditEvents.subjectId)),
      )
      .where(input.type ? eq(auditEvents.type, input.type) : undefined)
      .orderBy(desc(auditEvents.createdAt))
      .limit(input.limit ?? 200),
    db.selectDistinct({ type: auditEvents.type }).from(auditEvents).orderBy(auditEvents.type),
  ]);
  return { events: rows, types: types.map((row) => row.type) };
}

export type ChecklistStep = { key: string; done: boolean; href: string };

/** The owner's path to a first commission. Disappears from the overview once complete. */
/**
 * The owner's path from a working setup to a first commission. Stripe, the snippet and
 * checkout attribution are tracked by the "not ready to earn" alert on the dashboard, so they
 * are not repeated here.
 */
export async function adminChecklist(db: Database): Promise<ChecklistStep[]> {
  const [activePrograms, { approved }, earnings] = await Promise.all([
    countActivePrograms(db),
    partnerStatusCounts(db),
    db.$count(commissionEntries, eq(commissionEntries.kind, "earning")),
  ]);
  return [
    { key: "program", done: activePrograms > 0, href: "/admin/programs" },
    { key: "partner", done: approved > 0, href: "/admin/partners" },
    { key: "commission", done: earnings > 0, href: "/admin/commissions" },
  ];
}

/** The partner's path to a first payout, across their programs. */
export async function portalChecklist(
  db: Database,
  input: { partnerIds: string[]; approved: boolean; hasPayee: boolean; programId: string },
): Promise<ChecklistStep[]> {
  const ids = input.partnerIds;
  const [clickDays, earnings] = ids.length
    ? await Promise.all([
        db.$count(clickDaily, inArray(clickDaily.partnerId, ids)),
        db.$count(
          commissionEntries,
          and(inArray(commissionEntries.partnerId, ids), eq(commissionEntries.kind, "earning")),
        ),
      ])
    : [0, 0];
  const query = `?program=${input.programId}`;
  return [
    { key: "approved", done: input.approved, href: `/portal/programs${query}` },
    { key: "payout", done: input.hasPayee, href: `/portal/account?tab=payout` },
    { key: "share", done: clickDays > 0, href: `/portal/links${query}` },
    { key: "commission", done: earnings > 0, href: `/portal/payouts${query}` },
  ];
}
