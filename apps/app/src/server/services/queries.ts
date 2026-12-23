import { layerOverrides, nextPayoutDate, resolveCommissionRule } from "@betterrewards/core";
import type { BillingProvider } from "../../lib/provider-ids";
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../analytics/postgres-store";
import { keyedRequestSlot, oncePerRequest, oncePerRequestFor, requestSlot } from "../request-cache";
import type { Database } from "../db/index";
import {
  commissionEntries,
  commissionEntryItems,
  partnerGroups,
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
  webPrices,
  webProducts,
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
import { topPartners, withReportTotal } from "./analytics";
import { balances, notFullyReversed } from "./ledger";
import { readSettings } from "./settings";
import { overrideFromRow, programTermsFromRow } from "./terms";

const DAY = 24 * 60 * 60 * 1000;

// Read models for the admin UI and partner portal. Pure queries; no writes.

/** Sparse per-day rows aligned onto the chart's day skeleton. */
function fillDays(days: string[], points: { day: string; value: number }[]) {
  const byDay = new Map(points.map((point) => [point.day, point.value]));
  return days.map((day) => ({ day, value: byDay.get(day) ?? 0 }));
}

/**
 * Per-day, per-currency commission totals of the current period (from `since`) and the previous
 * one (`previousSince` up to `previousTo`), read in one pass; void entries excluded (same rules
 * as balances).
 */
async function ledgerWithPrevious(
  db: Database,
  range: { previousSince: Date; previousTo: Date; since: Date },
  partnerId?: string,
) {
  const rows = await db
    .select({
      current: sql<boolean>`${commissionEntries.createdAt} >= ${range.since}`,
      day: sql<string>`to_char(date_trunc('day', ${commissionEntries.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`,
      currency: commissionEntries.currency,
      earnings: sql<number>`coalesce(sum(${commissionEntries.amount}), 0)::bigint`.mapWith(Number),
      revenue:
        sql<number>`coalesce(sum(${commissionEntries.commissionableRevenue}) filter (where ${commissionEntries.kind} = 'earning' and ${notFullyReversed}), 0)::bigint`.mapWith(
          Number,
        ),
    })
    .from(commissionEntries)
    .where(
      and(
        gte(commissionEntries.createdAt, range.previousSince),
        or(
          lt(commissionEntries.createdAt, range.previousTo),
          gte(commissionEntries.createdAt, range.since),
        ),
        sql`${commissionEntries.state} <> 'void'`,
        partnerId ? eq(commissionEntries.partnerId, partnerId) : undefined,
      ),
    )
    .groupBy(sql`1`, sql`2`, commissionEntries.currency);
  return {
    ledger: rows.filter((row) => row.current),
    previousLedger: rows.filter((row) => !row.current),
  };
}

type LedgerRow = Awaited<ReturnType<typeof ledgerWithPrevious>>["ledger"][number];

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

/**
 * Daily clicks of the current 30 days and the 30 before, read in one pass: the previous period
 * ends the day before the current one starts.
 */
async function clicksWithPrevious(
  analytics: ReturnType<typeof createPostgresAnalyticsStore>,
  range: { previousSince: Date; since: Date; now: Date; partnerId?: string },
) {
  const rows = await analytics.dailyClicks({
    from: range.previousSince,
    to: range.now,
    ...(range.partnerId ? { partnerId: range.partnerId } : {}),
  });
  const firstCurrentDay = range.since.toISOString().slice(0, 10);
  return {
    daily: rows.filter((row) => row.day >= firstCurrentDay),
    previousDaily: rows.filter((row) => row.day < firstCurrentDay),
  };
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

/**
 * Partners waiting for review and approved ones, in one read. Once per GET request: the admin
 * menu, the overview and its checklist all show them.
 */
export function partnerStatusCounts(db: Database) {
  return oncePerRequest(partnerStatusSlot, async () => {
    const [row] = await db
      .select({
        pending: sql<number>`(count(*) filter (where ${partners.status} = 'pending'))::int`,
        approved: sql<number>`(count(*) filter (where ${partners.status} = 'approved'))::int`,
      })
      .from(partners);
    return { pending: row?.pending ?? 0, approved: row?.approved ?? 0 };
  });
}

const partnerStatusSlot = requestSlot<{ pending: number; approved: number }>();

/** Active programs. Once per GET request: the onboarding status and the checklist count them. */
export function countActivePrograms(db: Database) {
  return oncePerRequest(activeProgramsSlot, () =>
    db.$count(programs, eq(programs.status, "active")),
  );
}

const activeProgramsSlot = requestSlot<number>();

/** Payouts in a batch that are not marked paid (or failed) yet. */
export function countUnpaidPayouts(db: Database) {
  return db.$count(payouts, eq(payouts.status, "pending"));
}

export async function adminOverview(db: Database, now: Date, report?: ReportCurrency) {
  const since = new Date(now.getTime() - 29 * DAY);
  const previousSince = new Date(now.getTime() - 59 * DAY);
  const previousTo = new Date(now.getTime() - 30 * DAY);
  const analytics = createPostgresAnalyticsStore(db);
  const [
    { daily, previousDaily },
    referrers,
    totals,
    newReferrals,
    joinedPartners,
    partnerCounts,
    { ledger, previousLedger },
    referralSeries,
    applications,
    config,
    salesCount,
    reportCurrency,
    busiest,
  ] = await Promise.all([
    clicksWithPrevious(analytics, { previousSince, since, now }),
    analytics.topReferrers({ from: since, to: now }, 5),
    balances(db),
    db.$count(referrals, gte(referrals.createdAt, since)),
    db.$count(partners, and(eq(partners.status, "approved"), gte(partners.createdAt, since))),
    partnerStatusCounts(db),
    ledgerWithPrevious(db, { previousSince, previousTo, since }),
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
    readSettings(db),
    db.$count(
      commissionEntries,
      and(
        eq(commissionEntries.kind, "earning"),
        gte(commissionEntries.createdAt, since),
        sql`${commissionEntries.state} <> 'void'`,
        notFullyReversed,
      ),
    ),
    report ?? readReportCurrency(db, { now }),
    topPartners(db, { from: since, now }, 5),
  ]);
  const days = daily.map((row) => row.day);
  const payoutDay = config?.payoutDay ?? null;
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
    activePartners: partnerCounts.approved,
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
    pendingPartners: partnerCounts.pending,
    applications,
    /** Partners with clicks or customers in the period, busiest first. */
    topPartners: busiest.map(withReportTotal(reportCurrency)),
    businessName: config?.businessName ?? "",
    payoutMinimums: config?.payoutMinimums ?? {},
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
        /** A group id, or null for partners in no group; left out for either. */
        groupId?: string | null;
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
      source: partners.source,
      leftAt: partners.leftAt,
      programId: partners.programId,
      programName: programs.name,
      groupId: partners.groupId,
      groupName: partnerGroups.name,
      createdAt: partners.createdAt,
      referrals: sql<number>`(select count(*)::int from ${referrals} r where r.partner_id = ${partners.id})`,
      code: sql<
        string | null
      >`(select rc.code from ${referralCodes} rc where rc.partner_id = ${partners.id} and rc.disabled_at is null order by rc.created_at limit 1)`,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .leftJoin(partnerGroups, eq(partnerGroups.id, partners.groupId))
    .where(
      and(
        opts.status ? eq(partners.status, opts.status) : undefined,
        opts.programId ? eq(partners.programId, opts.programId) : undefined,
        opts.groupId === null
          ? isNull(partners.groupId)
          : opts.groupId
            ? eq(partners.groupId, opts.groupId)
            : undefined,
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
    .select({
      partner: partners,
      program: programs,
      override: partnerOverrides,
      group: partnerGroups,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .leftJoin(partnerOverrides, eq(partnerOverrides.partnerId, partners.id))
    .leftJoin(
      partnerGroups,
      and(eq(partnerGroups.id, partners.groupId), eq(partnerGroups.programId, partners.programId)),
    )
    .where(eq(partners.id, partnerId));
  if (!row) return null;
  const [codes, promos, totals, entries, programGroups] = await Promise.all([
    db.select().from(referralCodes).where(eq(referralCodes.partnerId, partnerId)),
    db.select().from(promotionCodes).where(eq(promotionCodes.partnerId, partnerId)),
    balances(db, partnerId),
    listEntries(db, { partnerId, limit: 50 }),
    db
      .select({ id: partnerGroups.id, name: partnerGroups.name })
      .from(partnerGroups)
      .where(eq(partnerGroups.programId, row.program.id))
      .orderBy(asc(partnerGroups.createdAt), asc(partnerGroups.id)),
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
  const groupOverride = overrideFromRow(row.group ?? undefined);
  const ownOverride = overrideFromRow(row.override ?? undefined);
  const programRule = programTermsFromRow(row.program, []);
  return {
    partner: row.partner,
    program: row.program,
    otherPrograms,
    /** The partner's own terms; empty fields inherit the group's, then the program's. */
    override: ownOverride,
    group: row.group
      ? { id: row.group.id, name: row.group.name, programId: row.group.programId }
      : null,
    groupOverride,
    /** Every group in this partner's program, for the group picker. */
    programGroups,
    /** Rate, duration and hold days in force, after all three layers. */
    effective: resolveCommissionRule(programRule, layerOverrides(groupOverride, ownOverride)),
    /** What a partner field inherits when empty: the group's terms over the program's. */
    inherited: resolveCommissionRule(programRule, groupOverride),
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
      test: commissionEntries.test,
      customerId: referrals.customerKey,
      source: referrals.source,
      // A later payment of a customer who already paid once: a renewal, not a new customer.
      // An imported customer counts as already-paid from the old platform too.
      renewal: sql<boolean>`(exists (select 1 from commission_entries prior where prior.referral_id = ${commissionEntries.referralId} and prior.kind = 'earning' and prior.created_at < ${commissionEntries.createdAt}) or ${referrals.earnedSince} is not null)`,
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
          name: webProducts.name,
          productId: commissionEntryItems.productId,
        })
        .from(commissionEntryItems)
        .leftJoin(webProducts, eq(webProducts.id, commissionEntryItems.productId))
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
  return (
    db
      .execute<{ currency: string; amount: string; partners: number }>(sql`
    select e.currency, sum(e.amount)::bigint as amount, count(distinct e.partner_id)::int as partners
    from ${commissionEntries} e
    left join payout_items i on i.entry_id = e.id
    where e.state = 'approved' and i.entry_id is null
    group by e.currency order by e.currency`)
      // A total can pass 2^31 minor units (VND, IDR) though no single entry does: bigint, read as number.
      .then((result) => result.rows.map((row) => ({ ...row, amount: Number(row.amount) })))
  );
}

/** Stripe products with their prices (amount and billing period, for discount previews). */
/** The imported web products with their prices: every provider's, or one provider's. */
export async function listWebCatalog(db: Database, provider?: BillingProvider) {
  const [products, prices] = await Promise.all([
    db
      .select()
      .from(webProducts)
      .where(provider ? eq(webProducts.provider, provider) : undefined)
      .orderBy(asc(webProducts.name)),
    db.select().from(webPrices).orderBy(asc(webPrices.unitAmount)),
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
    // No `urlEncrypted`: a chat URL is a credential, the console only ever sees the masked `url`.
    db
      .select({
        id: webhookEndpoints.id,
        kind: webhookEndpoints.kind,
        url: webhookEndpoints.url,
        description: webhookEndpoints.description,
        eventTypes: webhookEndpoints.eventTypes,
        enabled: webhookEndpoints.enabled,
        createdAt: webhookEndpoints.createdAt,
        updatedAt: webhookEndpoints.updatedAt,
      })
      .from(webhookEndpoints)
      .orderBy(asc(webhookEndpoints.createdAt)),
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
  const [row, team] = await Promise.all([
    readSettings(db),
    db
      .select({ id: users.id, email: users.email, name: users.name, role: users.role })
      .from(users)
      .where(inArray(users.role, ["owner", "admin"]))
      .orderBy(asc(users.createdAt)),
  ]);
  return { settings: row, team };
}

// ---------------------------------------------------------------------------------------------
// Partner portal

/** Every program membership of an account, oldest first. */
/**
 * The account's memberships, oldest first, with their programs. Once per page load: the portal
 * layout, its onboarding check and the page each ask.
 */
export function partnersForUser(db: Database, userId: string) {
  return oncePerRequestFor(membershipsSlot, userId, () => loadMemberships(db, userId));
}

function loadMemberships(db: Database, userId: string) {
  return db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.userId, userId))
    .orderBy(asc(partners.createdAt));
}

const membershipsSlot = keyedRequestSlot<Awaited<ReturnType<typeof loadMemberships>>>();

/**
 * Every program's id and whether it takes partners (status, end), oldest first. Once per page
 * load: the portal's sidebar, onboarding check and overview each look for open programs.
 */
export function programStates(db: Database) {
  return oncePerRequest(programStatesSlot, () =>
    db
      .select({
        id: programs.id,
        status: programs.status,
        endsAt: programs.endsAt,
        listed: programs.listed,
      })
      .from(programs)
      .orderBy(asc(programs.createdAt)),
  );
}

const programStatesSlot = requestSlot<
  {
    id: string;
    status: (typeof programs.$inferSelect)["status"];
    endsAt: Date | null;
    listed: boolean;
  }[]
>();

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
    { daily, previousDaily },
    totals,
    referralCount,
    periodReferrals,
    periodLinkReferrals,
    previousReferrals,
    codes,
    promos,
    payoutRows,
    { ledger, previousLedger },
    referralSeries,
    config,
    reportCurrency,
  ] = await Promise.all([
    clicksWithPrevious(analytics, { previousSince, since, now, partnerId }),
    balances(db, partnerId),
    db.$count(referrals, eq(referrals.partnerId, partnerId)),
    db.$count(referrals, and(eq(referrals.partnerId, partnerId), gte(referrals.createdAt, since))),
    db.$count(
      referrals,
      and(
        eq(referrals.partnerId, partnerId),
        gte(referrals.createdAt, since),
        eq(referrals.source, "click"),
      ),
    ),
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
    ledgerWithPrevious(db, { previousSince, previousTo, since }, partnerId),
    dailyReferrals(db, since, partnerId),
    readSettings(db),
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
    /** Of those, the customers who came through a link: the conversion rate's numerator. */
    linkReferrals30: periodLinkReferrals,
    referralsPrevious: previousReferrals,
    clicks: sumOf(daily, (row) => row.clicks),
    /** Clicks without bots: the conversion rate's denominator, as in Analytics. */
    visits: sumOf(daily, (row) => row.visits),
    previousClicks: sumOf(previousDaily, (row) => row.clicks),
    earned30: ledgerTotal(reportCurrency, ledger, "earnings"),
    earnedPrevious: ledgerTotal(reportCurrency, previousLedger, "earnings"),
    codes: codes.map((row) => row.code),
    promotionCodes: promos,
    payouts: payoutRows,
    payoutMinimums: config?.payoutMinimums ?? {},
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
