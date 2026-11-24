import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import {
  auditEvents,
  clicks,
  commissionEntries,
  commissionEntryItems,
  partners,
  programs,
  referrals,
  settings,
  stripeEvents,
  stripeProducts,
  users,
} from "../db/schema/index";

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
      partnerId: partners.id,
      partnerName: partners.name,
      programName: programs.name,
      customerId: referrals.stripeCustomerId,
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
          productId: commissionEntryItems.stripeProductId,
          productName: stripeProducts.name,
          amount: commissionEntryItems.amount,
          eligible: commissionEntryItems.eligible,
        })
        .from(commissionEntryItems)
        .leftJoin(stripeProducts, eq(stripeProducts.id, commissionEntryItems.stripeProductId))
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

/** Who did what, newest first. `data` is rendered as text in the log. */
export async function listAuditEvents(db: Database, input: { type?: string; limit?: number }) {
  const [rows, types] = await Promise.all([
    db
      .select({
        id: auditEvents.id,
        type: auditEvents.type,
        actorEmail: users.email,
        subjectType: auditEvents.subjectType,
        subjectId: auditEvents.subjectId,
        data: sql<string | null>`${auditEvents.data}::text`,
        createdAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorUserId))
      .where(input.type ? eq(auditEvents.type, input.type) : undefined)
      .orderBy(desc(auditEvents.createdAt))
      .limit(input.limit ?? 200),
    db.selectDistinct({ type: auditEvents.type }).from(auditEvents).orderBy(auditEvents.type),
  ]);
  return { events: rows, types: types.map((row) => row.type) };
}

export type ChecklistStep = { key: string; done: boolean; href: string };

/** The owner's path to a first commission. Disappears from the overview once complete. */
export async function adminChecklist(db: Database): Promise<ChecklistStep[]> {
  const [settingsRow] = await db
    .select({
      permissions: settings.stripePermissions,
      installVerifiedAt: settings.installVerifiedAt,
      attributionVerifiedAt: settings.attributionVerifiedAt,
    })
    .from(settings);
  const [events, catalog, activePrograms, approved, clickCount, earnings, clickReferrals] =
    await Promise.all([
      db.$count(stripeEvents),
      db.$count(stripeProducts),
      db.$count(programs, eq(programs.status, "active")),
      db.$count(partners, eq(partners.status, "approved")),
      db.$count(clicks),
      db.$count(commissionEntries, eq(commissionEntries.kind, "earning")),
      db.$count(referrals, eq(referrals.source, "click")),
    ]);
  return [
    {
      key: "stripeKey",
      // A working key is proven by the permission probe or an imported catalog. A webhook
      // event only proves the webhook secret, which can be set without any API key.
      done: settingsRow?.permissions?.keyValid === true || catalog > 0,
      href: "/admin/stripe",
    },
    {
      key: "webhook",
      done: events > 0 || settingsRow?.permissions?.webhookVerified === true,
      href: "/admin/stripe",
    },
    { key: "catalog", done: catalog > 0, href: "/admin/stripe" },
    { key: "program", done: activePrograms > 0, href: "/admin/programs" },
    { key: "partner", done: approved > 0, href: "/admin/partners" },
    {
      key: "click",
      done: clickCount > 0 || Boolean(settingsRow?.installVerifiedAt),
      href: "/admin/install",
    },
    {
      key: "attribution",
      done: Boolean(settingsRow?.attributionVerifiedAt) || clickReferrals > 0,
      href: "/admin/install",
    },
    { key: "commission", done: earnings > 0, href: "/admin/commissions" },
  ];
}

/** The partner's path to a first payout, across their programs. */
export async function portalChecklist(
  db: Database,
  input: { partnerIds: string[]; approved: boolean; hasPayee: boolean; programId: string },
): Promise<ChecklistStep[]> {
  const ids = input.partnerIds;
  const [clickCount, customerCount, earnings] = ids.length
    ? await Promise.all([
        db.$count(clicks, inArray(clicks.partnerId, ids)),
        db.$count(referrals, inArray(referrals.partnerId, ids)),
        db.$count(
          commissionEntries,
          and(inArray(commissionEntries.partnerId, ids), eq(commissionEntries.kind, "earning")),
        ),
      ])
    : [0, 0, 0];
  const query = `?program=${input.programId}`;
  return [
    { key: "approved", done: input.approved, href: `/portal/programs${query}` },
    { key: "payout", done: input.hasPayee, href: `/portal/payouts${query}` },
    { key: "share", done: clickCount > 0, href: `/portal/links${query}` },
    { key: "customer", done: customerCount > 0, href: `/portal/analytics${query}` },
    { key: "commission", done: earnings > 0, href: `/portal/commissions${query}` },
  ];
}
