import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../analytics/postgres-store";
import type { Database } from "../db/index";
import {
  clicks,
  commissionEntries,
  partnerOverrides,
  partners,
  payoutBatches,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  stripeEvents,
  stripeProducts,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "../db/schema/index";
import { balances } from "./ledger";
import { overrideFromRow } from "./terms";

const DAY = 24 * 60 * 60 * 1000;

// Read models for the admin UI and partner portal. Pure queries; no writes.

export async function adminOverview(db: Database, now: Date) {
  const since = new Date(now.getTime() - 29 * DAY);
  const analytics = createPostgresAnalyticsStore(db);
  const [daily, referrers, totals, newReferrals, pendingPartners, recentEvents] = await Promise.all(
    [
      analytics.dailyClicks({ from: since, to: now }),
      analytics.topReferrers({ from: since, to: now }, 5),
      balances(db),
      db.$count(referrals, gte(referrals.createdAt, since)),
      db.$count(partners, eq(partners.status, "pending")),
      db
        .select({
          id: stripeEvents.id,
          type: stripeEvents.type,
          status: stripeEvents.status,
          result: sql<string | null>`${stripeEvents.outcome}->>'result'`,
          reason: sql<string | null>`${stripeEvents.outcome}->>'reason'`,
          error: stripeEvents.error,
          receivedAt: stripeEvents.receivedAt,
        })
        .from(stripeEvents)
        .orderBy(desc(stripeEvents.receivedAt))
        .limit(8),
    ],
  );
  return {
    daily,
    referrers,
    balances: totals,
    clicks: daily.reduce((sum, day) => sum + day.clicks, 0),
    visits: daily.reduce((sum, day) => sum + day.visits, 0),
    newReferrals,
    pendingPartners,
    recentEvents,
  };
}

export async function listPartners(
  db: Database,
  status?: (typeof partners.status.enumValues)[number],
) {
  const rows = await db
    .select({
      id: partners.id,
      name: partners.name,
      email: partners.email,
      status: partners.status,
      externalId: partners.externalId,
      programName: programs.name,
      createdAt: partners.createdAt,
      referrals: sql<number>`(select count(*)::int from ${referrals} r where r.partner_id = ${partners.id})`,
      code: sql<
        string | null
      >`(select rc.code from ${referralCodes} rc where rc.partner_id = ${partners.id} and rc.disabled_at is null order by rc.created_at limit 1)`,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(status ? eq(partners.status, status) : undefined)
    .orderBy(desc(partners.createdAt));
  return rows;
}

export async function partnerDetail(db: Database, partnerId: string) {
  const [row] = await db
    .select({ partner: partners, program: programs, override: partnerOverrides })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .leftJoin(partnerOverrides, eq(partnerOverrides.partnerId, partners.id))
    .where(eq(partners.id, partnerId));
  if (!row) return null;
  const [codes, promos, totals, entries] = await Promise.all([
    db.select().from(referralCodes).where(eq(referralCodes.partnerId, partnerId)),
    db.select().from(promotionCodes).where(eq(promotionCodes.partnerId, partnerId)),
    balances(db, partnerId),
    listEntries(db, { partnerId, limit: 50 }),
  ]);
  // The same person's memberships in other programs (same email).
  const otherPrograms = await db
    .select({ partnerId: partners.id, programName: programs.name, status: partners.status })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        sql`lower(${partners.email}) = ${row.partner.email.toLowerCase()}`,
        sql`${partners.id} <> ${partnerId}`,
      ),
    );
  return {
    partner: row.partner,
    program: row.program,
    otherPrograms,
    override: overrideFromRow(row.override ?? undefined),
    codes,
    promotionCodes: promos,
    balances: totals,
    entries,
  };
}

export async function listEntries(
  db: Database,
  input: {
    partnerId?: string;
    state?: (typeof commissionEntries.state.enumValues)[number];
    limit?: number;
  },
) {
  return db
    .select({
      id: commissionEntries.id,
      kind: commissionEntries.kind,
      amount: commissionEntries.amount,
      currency: commissionEntries.currency,
      state: commissionEntries.state,
      availableAt: commissionEntries.availableAt,
      createdAt: commissionEntries.createdAt,
      voidReason: commissionEntries.voidReason,
      partnerId: commissionEntries.partnerId,
      partnerName: partners.name,
    })
    .from(commissionEntries)
    .innerJoin(partners, eq(partners.id, commissionEntries.partnerId))
    .where(
      and(
        input.partnerId ? eq(commissionEntries.partnerId, input.partnerId) : undefined,
        input.state ? eq(commissionEntries.state, input.state) : undefined,
      ),
    )
    .orderBy(desc(commissionEntries.createdAt))
    .limit(input.limit ?? 200);
}

export async function listPayoutBatches(db: Database) {
  const batches = await db.select().from(payoutBatches).orderBy(desc(payoutBatches.createdAt));
  const rows = batches.length
    ? await db
        .select({
          batchId: payouts.batchId,
          id: payouts.id,
          currency: payouts.currency,
          amount: payouts.amount,
          status: payouts.status,
          reference: payouts.reference,
          error: payouts.error,
          partnerId: payouts.partnerId,
          partnerName: partners.name,
          partnerEmail: partners.email,
          partnerExternalId: partners.externalId,
        })
        .from(payouts)
        .innerJoin(partners, eq(partners.id, payouts.partnerId))
        .where(
          inArray(
            payouts.batchId,
            batches.map((batch) => batch.id),
          ),
        )
        .orderBy(asc(partners.name))
    : [];
  return batches.map((batch) => ({
    ...batch,
    payouts: rows.filter((row) => row.batchId === batch.id),
  }));
}

export async function payableSummary(db: Database) {
  return db
    .execute<{ currency: string; amount: number; partners: number }>(sql`
    select e.currency, sum(e.amount)::int as amount, count(distinct e.partner_id)::int as partners
    from ${commissionEntries} e
    left join payout_items i on i.entry_id = e.id
    where e.state = 'approved' and i.entry_id is null
    group by e.currency order by e.currency`)
    .then((result) => result.rows);
}

export async function listStripeEvents(db: Database, limit = 50) {
  return db
    .select({
      id: stripeEvents.id,
      type: stripeEvents.type,
      status: stripeEvents.status,
      result: sql<string | null>`${stripeEvents.outcome}->>'result'`,
      reason: sql<string | null>`${stripeEvents.outcome}->>'reason'`,
      error: stripeEvents.error,
      livemode: stripeEvents.livemode,
      receivedAt: stripeEvents.receivedAt,
    })
    .from(stripeEvents)
    .orderBy(desc(stripeEvents.receivedAt))
    .limit(limit);
}

export async function listCatalog(db: Database) {
  return db.select().from(stripeProducts).orderBy(asc(stripeProducts.name));
}

export async function listWebhooks(db: Database) {
  const [endpoints, deliveries] = await Promise.all([
    db.select().from(webhookEndpoints).orderBy(asc(webhookEndpoints.createdAt)),
    db
      .select({
        id: webhookDeliveries.id,
        endpointId: webhookDeliveries.endpointId,
        eventId: webhookDeliveries.eventId,
        eventType: webhookDeliveries.eventType,
        status: webhookDeliveries.status,
        attempts: webhookDeliveries.attempts,
        lastStatusCode: webhookDeliveries.lastStatusCode,
        lastError: webhookDeliveries.lastError,
        nextAttemptAt: webhookDeliveries.nextAttemptAt,
        createdAt: webhookDeliveries.createdAt,
      })
      .from(webhookDeliveries)
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(50),
  ]);
  return { endpoints, deliveries };
}

export async function getSettings(db: Database) {
  const [row] = await db.select().from(settings);
  const team = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role })
    .from(users)
    .where(inArray(users.role, ["owner", "admin"]))
    .orderBy(asc(users.createdAt));
  return { settings: row ?? null, team };
}

// ---------------------------------------------------------------------------------------------
// Partner portal

/** Every program membership of an account, oldest first. */
export async function partnersForUser(db: Database, userId: string) {
  return db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.userId, userId))
    .orderBy(asc(partners.createdAt));
}

/** The account's membership in one program, if any. */
export async function partnerForUserInProgram(db: Database, userId: string, programId: string) {
  const rows = await partnersForUser(db, userId);
  return rows.find((row) => row.program.id === programId) ?? null;
}

export async function portalOverview(db: Database, partnerId: string, now: Date) {
  const since = new Date(now.getTime() - 29 * DAY);
  const analytics = createPostgresAnalyticsStore(db);
  const [daily, totals, referralCount, codes, promos, payoutRows] = await Promise.all([
    analytics.dailyClicks({ from: since, to: now, partnerId }),
    balances(db, partnerId),
    db.$count(referrals, eq(referrals.partnerId, partnerId)),
    db
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(and(eq(referralCodes.partnerId, partnerId), sql`${referralCodes.disabledAt} is null`)),
    db
      .select({ code: promotionCodes.code, active: promotionCodes.active })
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, partnerId)),
    db
      .select({
        id: payouts.id,
        currency: payouts.currency,
        amount: payouts.amount,
        status: payouts.status,
        paidAt: payouts.paidAt,
        createdAt: payouts.createdAt,
      })
      .from(payouts)
      .where(eq(payouts.partnerId, partnerId))
      .orderBy(desc(payouts.createdAt))
      .limit(50),
  ]);
  const [clickTotal] = await db
    .select({ value: count() })
    .from(clicks)
    .where(and(eq(clicks.partnerId, partnerId), gte(clicks.createdAt, since)));
  return {
    daily,
    balances: totals,
    referrals: referralCount,
    clicks: clickTotal?.value ?? 0,
    codes: codes.map((row) => row.code),
    promotionCodes: promos,
    payouts: payoutRows,
  };
}
