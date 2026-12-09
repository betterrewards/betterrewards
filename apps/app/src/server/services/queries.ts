import { liveDiscountProgramIds } from "./discount-live";
import { nextPayoutDate } from "@betterrewards/core";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../analytics/postgres-store";
import type { Database } from "../db/index";
import {
  commissionEntries,
  commissionEntryItems,
  networkApplications,
  partnerOverrides,
  partnerProfiles,
  partnerProofFiles,
  partners,
  payeeDetails,
  payoutBatches,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  stripeEvents,
  stripePrices,
  stripeProducts,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "../db/schema/index";
import {
  inReportCurrency,
  type ReportCurrency,
  readReportCurrency,
  reportCurrencyLabel,
  toReportCurrency,
} from "./exchange-rates";
import { balances, notFullyReversed } from "./ledger";
import { overrideFromRow } from "./terms";

const DAY = 24 * 60 * 60 * 1000;

// Read models for the admin UI and partner portal. Pure queries; no writes.

/** Sparse per-day rows aligned onto the chart's day skeleton. */
function fillDays(days: string[], points: { day: string; value: number }[]) {
  const byDay = new Map(points.map((point) => [point.day, point.value]));
  return days.map((day) => ({ day, value: byDay.get(day) ?? 0 }));
}

/** Per-day, per-currency commission totals; void entries excluded (same rules as balances). */
async function dailyLedger(db: Database, range: { from: Date; to?: Date }, partnerId?: string) {
  return db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${commissionEntries.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`,
      currency: commissionEntries.currency,
      earnings: sql<number>`coalesce(sum(${commissionEntries.amount}), 0)::int`,
      revenue: sql<number>`coalesce(sum(${commissionEntries.commissionableRevenue}) filter (where ${commissionEntries.kind} = 'earning' and ${notFullyReversed}), 0)::int`,
    })
    .from(commissionEntries)
    .where(
      and(
        gte(commissionEntries.createdAt, range.from),
        range.to ? sql`${commissionEntries.createdAt} < ${range.to}` : undefined,
        sql`${commissionEntries.state} <> 'void'`,
        partnerId ? eq(commissionEntries.partnerId, partnerId) : undefined,
      ),
    )
    .groupBy(sql`1`, commissionEntries.currency);
}

type LedgerRow = Awaited<ReturnType<typeof dailyLedger>>[number];

/** A ledger field totalled in the report currency; amounts without a rate are listed apart. */
const ledgerTotal = (report: ReportCurrency, rows: LedgerRow[], field: "revenue" | "earnings") =>
  inReportCurrency(
    report,
    rows.map((row) => ({ currency: row.currency, amount: row[field] })),
  );

/** A ledger field per day in the report currency (amounts without a rate left out). */
function ledgerSeries(
  report: ReportCurrency,
  days: string[],
  rows: LedgerRow[],
  field: "revenue" | "earnings",
) {
  const byDay = new Map<string, number>();
  for (const row of rows) {
    const value = toReportCurrency(report, row[field], row.currency);
    if (value !== null) byDay.set(row.day, (byDay.get(row.day) ?? 0) + value);
  }
  return fillDays(
    days,
    [...byDay].map(([day, value]) => ({ day, value })),
  );
}

/** Per-day attributed customers. */
async function dailyReferrals(db: Database, from: Date, partnerId?: string) {
  return db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${referrals.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`,
      value: sql<number>`count(*)::int`,
    })
    .from(referrals)
    .where(
      and(
        gte(referrals.createdAt, from),
        partnerId ? eq(referrals.partnerId, partnerId) : undefined,
      ),
    )
    .groupBy(sql`1`);
}

const sumOf = <T>(rows: T[], pick: (row: T) => number) =>
  rows.reduce((total, row) => total + pick(row), 0);

export function countPendingPartners(db: Database) {
  return db.$count(partners, eq(partners.status, "pending"));
}

export function countActivePartners(db: Database) {
  return db.$count(partners, eq(partners.status, "approved"));
}

/** Payouts in a batch that are not marked paid (or failed) yet. */
export function countUnpaidPayouts(db: Database) {
  return db.$count(payouts, eq(payouts.status, "pending"));
}

/** Applications from the network, decided under Admin → Network. They have no partner row yet. */
export function countPendingNetworkApplications(db: Database) {
  return db.$count(networkApplications, eq(networkApplications.status, "pending"));
}

export async function adminOverview(db: Database, now: Date, report?: ReportCurrency) {
  const since = new Date(now.getTime() - 29 * DAY);
  const previousSince = new Date(now.getTime() - 59 * DAY);
  const previousTo = new Date(now.getTime() - 30 * DAY);
  const analytics = createPostgresAnalyticsStore(db);
  const [
    daily,
    previousDaily,
    referrers,
    totals,
    newReferrals,
    joinedPartners,
    pendingPartners,
    recentEvents,
    ledger,
    referralSeries,
    applications,
    activePrograms,
    settingsRows,
    previousLedger,
    activePartners,
    salesCount,
    pendingNetworkApplications,
    reportCurrency,
  ] = await Promise.all([
    analytics.dailyClicks({ from: since, to: now }),
    analytics.dailyClicks({ from: previousSince, to: previousTo }),
    analytics.topReferrers({ from: since, to: now }, 5),
    balances(db),
    db.$count(referrals, gte(referrals.createdAt, since)),
    db.$count(partners, and(eq(partners.status, "approved"), gte(partners.createdAt, since))),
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
    dailyLedger(db, { from: since }),
    dailyReferrals(db, since),
    db
      .select({
        id: partners.id,
        name: partners.name,
        note: partners.applicationNote,
        email: partners.email,
        programName: programs.name,
        createdAt: partners.createdAt,
        // Shown on the card so the owner can judge an application without opening it.
        channels: partnerProfiles.channels,
        proofLinks: partnerProfiles.proofLinks,
        proofFileCount: sql<number>`(select count(*)::int from ${partnerProofFiles} pf where pf.user_id = ${partners.userId})`,
      })
      .from(partners)
      .innerJoin(programs, eq(programs.id, partners.programId))
      .leftJoin(partnerProfiles, eq(partnerProfiles.userId, partners.userId))
      .where(eq(partners.status, "pending"))
      .orderBy(desc(partners.createdAt))
      .limit(5),
    db
      .select({
        id: programs.id,
        name: programs.name,
        rateType: programs.rateType,
        rateBps: programs.rateBps,
        rateAmount: programs.rateAmount,
        rateCurrency: programs.rateCurrency,
        durationKind: programs.durationKind,
        durationMonths: programs.durationMonths,
        holdDays: programs.holdDays,
        attributionWindowDays: programs.attributionWindowDays,
        discountBps: programs.discountBps,
        stripeCouponId: programs.stripeCouponId,
        appleOfferId: programs.appleOfferId,
        googlePlayOfferId: programs.googlePlayOfferId,
        networkListed: programs.networkListed,
      })
      .from(programs)
      .where(eq(programs.status, "active"))
      .orderBy(asc(programs.createdAt)),
    db.select().from(settings).limit(1),
    dailyLedger(db, { from: previousSince, to: previousTo }),
    db.$count(partners, eq(partners.status, "approved")),
    db.$count(
      commissionEntries,
      and(
        eq(commissionEntries.kind, "earning"),
        gte(commissionEntries.createdAt, since),
        sql`${commissionEntries.state} <> 'void'`,
        notFullyReversed,
      ),
    ),
    countPendingNetworkApplications(db),
    report ?? readReportCurrency(db, { now }),
  ]);
  const days = daily.map((row) => row.day);
  const payoutDay = settingsRows[0]?.payoutDay ?? null;
  const owed = (state: "pending" | "approved" | "paid") =>
    inReportCurrency(
      reportCurrency,
      totals.map((row) => ({ currency: row.currency, amount: row[state] })),
    );
  return {
    reportCurrency: reportCurrencyLabel(reportCurrency),
    revenue30: ledgerTotal(reportCurrency, ledger, "revenue"),
    revenuePrevious: ledgerTotal(reportCurrency, previousLedger, "revenue"),
    commission30: ledgerTotal(reportCurrency, ledger, "earnings"),
    /** Everything owed to partners, by state, in the report currency. */
    owed: { pending: owed("pending"), approved: owed("approved"), paid: owed("paid") },
    sales30: salesCount,
    activePartners,
    autoApprove: settingsRows[0]?.autoApprovePartners ?? false,
    payoutDay,
    nextPayoutOn: payoutDay ? nextPayoutDate(payoutDay, now) : null,
    daily,
    revenue: ledgerSeries(reportCurrency, days, ledger, "revenue"),
    commission: ledgerSeries(reportCurrency, days, ledger, "earnings"),
    sales: fillDays(days, referralSeries),
    referrers,
    balances: totals,
    clicks: sumOf(daily, (row) => row.clicks),
    visits: sumOf(daily, (row) => row.visits),
    previousClicks: sumOf(previousDaily, (row) => row.clicks),
    newReferrals,
    joinedPartners,
    pendingPartners,
    pendingNetworkApplications,
    recentEvents,
    applications,
    // The owner sees a discount nothing can give yet marked as not live (see discount-live).
    activePrograms: await (async () => {
      const live = await liveDiscountProgramIds(db, activePrograms);
      return activePrograms.map(
        ({ stripeCouponId: _c, appleOfferId: _a, googlePlayOfferId: _g, ...p }) => ({
          ...p,
          discountLive: live.has(p.id),
        }),
      );
    })(),
    businessName: settingsRows[0]?.businessName ?? "",
    payoutMinimums: settingsRows[0]?.payoutMinimums ?? {},
    periodFrom: since,
    periodTo: now,
  };
}

export async function listPartners(
  db: Database,
  filter?:
    | (typeof partners.status.enumValues)[number]
    | {
        status?: (typeof partners.status.enumValues)[number];
        programId?: string;
        query?: string;
      },
) {
  const opts = typeof filter === "string" ? { status: filter } : (filter ?? {});
  const q = opts.query?.trim().toLowerCase();
  const pattern = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : null;
  const rows = await db
    .select({
      id: partners.id,
      name: partners.name,
      email: partners.email,
      status: partners.status,
      externalId: partners.externalId,
      requestedCode: partners.requestedCode,
      leftAt: partners.leftAt,
      programId: partners.programId,
      programName: programs.name,
      createdAt: partners.createdAt,
      referrals: sql<number>`(select count(*)::int from ${referrals} r where r.partner_id = ${partners.id})`,
      code: sql<
        string | null
      >`(select rc.code from ${referralCodes} rc where rc.partner_id = ${partners.id} and rc.disabled_at is null order by rc.created_at limit 1)`,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        opts.status ? eq(partners.status, opts.status) : undefined,
        opts.programId ? eq(partners.programId, opts.programId) : undefined,
        pattern
          ? sql`(
              lower(${partners.name}) like ${pattern} escape '\\'
              or lower(${partners.email}) like ${pattern} escape '\\'
              or lower(coalesce(${partners.requestedCode}, '')) like ${pattern} escape '\\'
              or lower(coalesce(${partners.externalId}, '')) like ${pattern} escape '\\'
              or exists (
                select 1 from ${referralCodes} rc
                where rc.partner_id = ${partners.id}
                  and lower(rc.code) like ${pattern} escape '\\'
              )
            )`
          : undefined,
      ),
    )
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

/**
 * The partner's referred customers, newest first, with what each earned so far (earnings minus
 * reversals; void entries excluded, matching the balances query). One row per currency.
 */
export async function listEntries(
  db: Database,
  input: {
    partnerId?: string;
    state?: (typeof commissionEntries.state.enumValues)[number];
    limit?: number;
    /**
     * Partners see product names only (never raw Stripe ids) and no Stripe customer ids; the
     * owner keeps both for reconciliation.
     */
    forPartner?: boolean;
  },
) {
  const rows = await db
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
      revenue: commissionEntries.commissionableRevenue,
      customerId: referrals.stripeCustomerId,
      source: referrals.source,
      // A later payment of a customer who already paid once: a renewal, not a new customer.
      renewal: sql<boolean>`exists (select 1 from commission_entries prior where prior.referral_id = ${commissionEntries.referralId} and prior.kind = 'earning' and prior.created_at < ${commissionEntries.createdAt})`,
    })
    .from(commissionEntries)
    .innerJoin(partners, eq(partners.id, commissionEntries.partnerId))
    .leftJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .where(
      and(
        input.partnerId ? eq(commissionEntries.partnerId, input.partnerId) : undefined,
        input.state ? eq(commissionEntries.state, input.state) : undefined,
      ),
    )
    .orderBy(desc(commissionEntries.createdAt))
    .limit(input.limit ?? 200);
  const items = rows.length
    ? await db
        .select({
          entryId: commissionEntryItems.entryId,
          name: stripeProducts.name,
          productId: commissionEntryItems.stripeProductId,
        })
        .from(commissionEntryItems)
        .leftJoin(stripeProducts, eq(stripeProducts.id, commissionEntryItems.stripeProductId))
        .where(
          inArray(
            commissionEntryItems.entryId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(asc(commissionEntryItems.position))
    : [];
  return rows.map((row) => ({
    ...row,
    customerId: input.forPartner ? null : row.customerId,
    products: [
      ...new Set(
        items
          .filter((item) => item.entryId === row.id)
          .map((item) => item.name ?? (input.forPartner ? null : item.productId))
          .filter((name): name is string => Boolean(name)),
      ),
    ],
  }));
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
          provider: payouts.provider,
          providerPayoutId: payouts.providerPayoutId,
          providerBatchId: payouts.providerBatchId,
          providerStatus: payouts.providerStatus,
          submittedAt: payouts.submittedAt,
          lastSyncedAt: payouts.lastSyncedAt,
          reference: payouts.reference,
          error: payouts.error,
          partnerId: payouts.partnerId,
          userId: partners.userId,
          partnerName: partners.name,
          partnerEmail: partners.email,
          partnerExternalId: partners.externalId,
          payoutMethod: payeeDetails.method,
        })
        .from(payouts)
        .innerJoin(partners, eq(partners.id, payouts.partnerId))
        .leftJoin(payeeDetails, eq(payeeDetails.userId, partners.userId))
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

/** Stripe products with their prices (amount and billing period, for discount previews). */
export async function listCatalog(db: Database) {
  const [products, prices] = await Promise.all([
    db.select().from(stripeProducts).orderBy(asc(stripeProducts.name)),
    db.select().from(stripePrices).orderBy(asc(stripePrices.unitAmount)),
  ]);
  return products.map((product) => ({
    ...product,
    prices: prices
      .filter((price) => price.productId === product.id)
      .map((price) => ({
        id: price.id,
        currency: price.currency,
        unitAmount: price.unitAmount,
        recurringInterval: price.recurringInterval,
        recurringIntervalCount: price.recurringIntervalCount,
        active: price.active,
      })),
  }));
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

/** The settings page's data. Never the stored (encrypted) Stripe credentials. */
export async function getSettings(db: Database) {
  const [stored] = await db.select().from(settings);
  const row = stored ? withoutStoredSecrets(stored) : undefined;
  const team = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role })
    .from(users)
    .where(inArray(users.role, ["owner", "admin"]))
    .orderBy(asc(users.createdAt));
  return { settings: row ?? null, team };
}

/** Drops the encrypted credential columns, which only the server needs to read. */
export function withoutStoredSecrets<T extends Record<string, unknown>>(
  row: T,
): Omit<T, "stripeApiKeyEncrypted" | "stripeWebhookSecretEncrypted"> {
  const { stripeApiKeyEncrypted: _key, stripeWebhookSecretEncrypted: _secret, ...rest } = row;
  return rest;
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

export async function portalOverview(
  db: Database,
  partnerId: string,
  now: Date,
  report?: ReportCurrency,
) {
  const since = new Date(now.getTime() - 29 * DAY);
  const previousSince = new Date(now.getTime() - 59 * DAY);
  const previousTo = new Date(now.getTime() - 30 * DAY);
  const analytics = createPostgresAnalyticsStore(db);
  const [
    daily,
    previousDaily,
    totals,
    referralCount,
    periodReferrals,
    previousReferrals,
    codes,
    promos,
    payoutRows,
    ledger,
    previousLedger,
    referralSeries,
    settingsRows,
    reportCurrency,
  ] = await Promise.all([
    analytics.dailyClicks({ from: since, to: now, partnerId }),
    analytics.dailyClicks({ from: previousSince, to: previousTo, partnerId }),
    balances(db, partnerId),
    db.$count(referrals, eq(referrals.partnerId, partnerId)),
    db.$count(referrals, and(eq(referrals.partnerId, partnerId), gte(referrals.createdAt, since))),
    db.$count(
      referrals,
      and(
        eq(referrals.partnerId, partnerId),
        gte(referrals.createdAt, previousSince),
        sql`${referrals.createdAt} < ${previousTo}`,
      ),
    ),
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
        reference: payouts.reference,
        error: payouts.error,
        paidAt: payouts.paidAt,
        createdAt: payouts.createdAt,
      })
      .from(payouts)
      .where(eq(payouts.partnerId, partnerId))
      .orderBy(desc(payouts.createdAt))
      .limit(50),
    dailyLedger(db, { from: since }, partnerId),
    dailyLedger(db, { from: previousSince, to: previousTo }, partnerId),
    dailyReferrals(db, since, partnerId),
    db.select().from(settings).limit(1),
    report ?? readReportCurrency(db, { now }),
  ]);
  const days = daily.map((row) => row.day);
  return {
    /** Earnings totals and the chart are in this currency; balances and payouts keep theirs. */
    reportCurrency: reportCurrencyLabel(reportCurrency),
    daily,
    earnings: ledgerSeries(reportCurrency, days, ledger, "earnings"),
    sales: fillDays(days, referralSeries),
    balances: totals,
    referrals: referralCount,
    referrals30: periodReferrals,
    referralsPrevious: previousReferrals,
    clicks: sumOf(daily, (row) => row.clicks),
    previousClicks: sumOf(previousDaily, (row) => row.clicks),
    earned30: ledgerTotal(reportCurrency, ledger, "earnings"),
    earnedPrevious: ledgerTotal(reportCurrency, previousLedger, "earnings"),
    codes: codes.map((row) => row.code),
    promotionCodes: promos,
    payouts: payoutRows,
    payoutMinimums: settingsRows[0]?.payoutMinimums ?? {},
    periodFrom: since,
    periodTo: now,
    greeting:
      now.getHours() >= 5 && now.getHours() < 12
        ? "morning"
        : now.getHours() >= 12 && now.getHours() < 18
          ? "afternoon"
          : "evening",
  };
}
