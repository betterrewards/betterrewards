import { and, desc, eq, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../analytics/postgres-store";
import type { Database } from "../db/index";
import {
  clicks,
  commissionEntries,
  partners,
  programs,
  referrals,
  referredUsers,
} from "../db/schema/index";
import {
  inReportCurrency,
  type ReportCurrency,
  readReportCurrency,
  reportCurrencyLabel,
} from "./exchange-rates";
import { notFullyReversed } from "./ledger";

// Analytics for a time range, for the whole instance (admin) or one account (portal).

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsDays = (typeof ANALYTICS_RANGES)[number];

const DAY = 24 * 60 * 60 * 1000;

/** The first moment of a range: whole UTC days, today's included, as the daily chart counts them. */
export function analyticsFrom(days: AnalyticsDays, now: Date): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(today - (days - 1) * DAY);
}

type MoneyRow = { currency: string; revenue: number; commission: number };
type Counters = {
  clicks: number;
  visits: number;
  /** Users the app or the site identified as referred ({@link referredUsers}). */
  users: number;
  /** Of those, the ones the app said signed up. */
  signups: number;
  customers: number;
  /**
   * Of those, the ones who came through a partner's link: the conversion rate compares them with
   * visits, as customers from a code or added by hand never visited.
   */
  linkCustomers: number;
  conversions: number;
  money: MoneyRow[];
};

const emptyCounters = (): Counters => ({
  clicks: 0,
  visits: 0,
  users: 0,
  signups: 0,
  customers: 0,
  linkCustomers: 0,
  conversions: 0,
  money: [],
});

function addMoney(rows: MoneyRow[], add: MoneyRow) {
  const row = rows.find((item) => item.currency === add.currency);
  if (row) {
    row.revenue += add.revenue;
    row.commission += add.commission;
  } else {
    rows.push({ ...add });
  }
}

function addCounters(target: Counters, add: Counters) {
  target.clicks += add.clicks;
  target.visits += add.visits;
  target.users += add.users;
  target.signups += add.signups;
  target.customers += add.customers;
  target.linkCustomers += add.linkCustomers;
  target.conversions += add.conversions;
  for (const money of add.money) addMoney(target.money, money);
}

const byBusiness = <T extends Counters>(rows: T[]) =>
  rows.toSorted(
    (a, b) => b.conversions - a.conversions || b.customers - a.customers || b.clicks - a.clicks,
  );

/** Revenue and commission in the report currency, beside the per-currency rows. */
export const withReportTotal =
  (report: ReportCurrency) =>
  <T extends Counters>(row: T) => ({
    ...row,
    total: {
      revenue: inReportCurrency(
        report,
        row.money.map((money) => ({ currency: money.currency, amount: money.revenue })),
      ),
      commission: inReportCurrency(
        report,
        row.money.map((money) => ({ currency: money.currency, amount: money.commission })),
      ),
    },
  });

type Range = { from: Date; now: Date };

/** Memberships with their program, all of them or those `partnerIds` / `programId` name. */
function memberships(db: Database, input: { partnerIds?: readonly string[]; programId?: string }) {
  return db
    .select({
      id: partners.id,
      name: partners.name,
      programId: programs.id,
      programName: programs.name,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        input.partnerIds ? inArray(partners.id, [...input.partnerIds]) : undefined,
        input.programId ? eq(programs.id, input.programId) : undefined,
      ),
    );
}

type Member = Awaited<ReturnType<typeof memberships>>[number];

type TimeColumn =
  | typeof clicks.createdAt
  | typeof referrals.createdAt
  | typeof referredUsers.firstSeenAt
  | typeof referredUsers.signedUpAt;

const inRange = (column: TimeColumn, range: Range) =>
  and(gte(column, range.from), lt(column, new Date(range.now.getTime() + 1)));

/**
 * Each member's clicks, users, sign-ups, customers, conversions and money in the range, in the
 * members' order.
 */
async function memberCounters(db: Database, members: Member[], range: Range) {
  const ids = members.map((member) => member.id);
  if (ids.length === 0) return [];
  const [clickRows, userRows, customerRows, moneyRows] = await Promise.all([
    db
      .select({
        partnerId: clicks.partnerId,
        clicks: sql<number>`count(*)::int`,
        visits: sql<number>`(count(*) filter (where not ${clicks.isBot}))::int`,
      })
      .from(clicks)
      .where(
        and(
          inArray(clicks.partnerId, ids),
          inRange(clicks.createdAt, range),
          ne(clicks.source, "code"),
        ),
      )
      .groupBy(clicks.partnerId),
    db
      .select({
        partnerId: referredUsers.partnerId,
        users: sql<number>`(count(*) filter (where ${inRange(referredUsers.firstSeenAt, range)}))::int`,
        signups: sql<number>`(count(*) filter (where ${inRange(referredUsers.signedUpAt, range)}))::int`,
      })
      .from(referredUsers)
      .where(
        and(
          inArray(referredUsers.partnerId, ids),
          or(inRange(referredUsers.firstSeenAt, range), inRange(referredUsers.signedUpAt, range)),
        ),
      )
      .groupBy(referredUsers.partnerId),
    db
      .select({
        partnerId: referrals.partnerId,
        customers: sql<number>`count(*)::int`,
        linkCustomers: sql<number>`(count(*) filter (where ${referrals.source} = 'click'))::int`,
      })
      .from(referrals)
      .where(and(inArray(referrals.partnerId, ids), inRange(referrals.createdAt, range)))
      .groupBy(referrals.partnerId),
    db
      .select({
        partnerId: commissionEntries.partnerId,
        currency: commissionEntries.currency,
        conversions: sql<number>`(count(*) filter (where ${commissionEntries.kind} = 'earning' and ${notFullyReversed}))::int`,
        revenue:
          sql<number>`coalesce(sum(${commissionEntries.commissionableRevenue}) filter (where ${commissionEntries.kind} = 'earning' and ${notFullyReversed}), 0)::bigint`.mapWith(
            Number,
          ),
        commission: sql<number>`coalesce(sum(${commissionEntries.amount}), 0)::bigint`.mapWith(
          Number,
        ),
      })
      .from(commissionEntries)
      .where(
        and(
          inArray(commissionEntries.partnerId, ids),
          gte(commissionEntries.createdAt, range.from),
          lt(commissionEntries.createdAt, new Date(range.now.getTime() + 1)),
          sql`${commissionEntries.state} <> 'void'`,
        ),
      )
      .groupBy(commissionEntries.partnerId, commissionEntries.currency),
  ]);

  const perPartner = new Map(ids.map((id) => [id, emptyCounters()]));
  for (const row of clickRows) {
    const counters = perPartner.get(row.partnerId);
    if (counters) {
      counters.clicks = row.clicks;
      counters.visits = row.visits;
    }
  }
  for (const row of userRows) {
    const counters = perPartner.get(row.partnerId);
    if (counters) {
      counters.users = row.users;
      counters.signups = row.signups;
    }
  }
  for (const row of customerRows) {
    const counters = perPartner.get(row.partnerId);
    if (counters) {
      counters.customers = row.customers;
      counters.linkCustomers = row.linkCustomers;
    }
  }
  for (const row of moneyRows) {
    const counters = perPartner.get(row.partnerId);
    if (!counters) continue;
    counters.conversions += row.conversions;
    addMoney(counters.money, {
      currency: row.currency,
      revenue: row.revenue,
      commission: row.commission,
    });
  }
  return members.map((member) => ({
    ...member,
    ...(perPartner.get(member.id) ?? emptyCounters()),
  }));
}

/**
 * The overview's busiest partners in the range: those with clicks, users or customers, by
 * conversions, then customers, then clicks. Totals in the report currency go on with `withReportTotal`.
 */
export async function topPartners(db: Database, range: Range, limit: number) {
  const rows = await memberCounters(db, await memberships(db, {}), range);
  return byBusiness(rows)
    .filter((row) => row.clicks > 0 || row.users > 0 || row.customers > 0)
    .slice(0, limit)
    .map(({ programId: _programId, ...row }) => row);
}

/**
 * `partnerIds` limits the report to those memberships (the portal); `programId` to one program.
 * Void commissions are left out, like everywhere else money is summed.
 */
export async function analyticsReport(
  db: Database,
  input: {
    days: AnalyticsDays;
    now: Date;
    partnerIds?: readonly string[];
    programId?: string;
    /** Read from the settings when left out. */
    report?: ReportCurrency;
  },
) {
  const from = analyticsFrom(input.days, input.now);
  const range = { from, now: input.now };
  const [report, members] = await Promise.all([
    input.report ?? readReportCurrency(db, { now: input.now }),
    memberships(db, input),
  ]);
  const withTotal = withReportTotal(report);
  const ids = members.map((member) => member.id);
  const analytics = createPostgresAnalyticsStore(db);
  const clickRange = { from, to: input.now, partnerIds: ids };
  if (ids.length === 0) {
    return {
      from,
      to: input.now,
      days: input.days,
      reportCurrency: reportCurrencyLabel(report),
      totals: withTotal(emptyCounters()),
      daily: await analytics.dailyClicks(clickRange),
      byProgram: [],
      byPartner: [],
      referrers: [],
      channels: [],
    };
  }

  const [counted, daily, referrers, channels] = await Promise.all([
    memberCounters(db, members, range),
    analytics.dailyClicks(clickRange),
    analytics.topReferrers(clickRange, 10),
    db
      .select({
        channel: sql<string>`${clicks.channel}`,
        clicks: sql<number>`count(*)::int`,
        visits: sql<number>`(count(*) filter (where not ${clicks.isBot}))::int`,
      })
      .from(clicks)
      .where(
        and(
          inArray(clicks.partnerId, ids),
          inRange(clicks.createdAt, range),
          ne(clicks.source, "code"),
          sql`${clicks.channel} is not null`,
        ),
      )
      .groupBy(clicks.channel)
      .orderBy(sql`count(*) desc`)
      .limit(20),
  ]);

  const totals = emptyCounters();
  const programsById = new Map<string, Counters & { id: string; name: string }>();
  const byPartner = counted.map(({ programId, programName, id, name, ...counters }) => {
    addCounters(totals, counters);
    const program = programsById.get(programId) ?? {
      id: programId,
      name: programName,
      ...emptyCounters(),
    };
    addCounters(program, counters);
    programsById.set(programId, program);
    return { id, name, programName, ...counters };
  });

  return {
    from,
    to: input.now,
    days: input.days,
    reportCurrency: reportCurrencyLabel(report),
    totals: withTotal(totals),
    daily,
    byProgram: byBusiness([...programsById.values()]).map(withTotal),
    byPartner: byBusiness(byPartner).slice(0, 50).map(withTotal),
    referrers,
    channels,
  };
}

/** Programs for the analytics filter. */
export async function analyticsPrograms(db: Database) {
  return db
    .select({ id: programs.id, name: programs.name })
    .from(programs)
    .orderBy(desc(programs.createdAt));
}
