import { and, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../analytics/postgres-store";
import type { Database } from "../db/index";
import { clicks, commissionEntries, partners, programs, referrals } from "../db/schema/index";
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

type MoneyRow = { currency: string; revenue: number; commission: number };
type Counters = {
  clicks: number;
  visits: number;
  customers: number;
  conversions: number;
  money: MoneyRow[];
};

const emptyCounters = (): Counters => ({
  clicks: 0,
  visits: 0,
  customers: 0,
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
  target.customers += add.customers;
  target.conversions += add.conversions;
  for (const money of add.money) addMoney(target.money, money);
}

const byBusiness = <T extends Counters>(rows: T[]) =>
  rows.toSorted(
    (a, b) => b.conversions - a.conversions || b.customers - a.customers || b.clicks - a.clicks,
  );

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
  const from = new Date(input.now.getTime() - (input.days - 1) * DAY);
  const report = input.report ?? (await readReportCurrency(db, { now: input.now }));
  /** Revenue and commission in the report currency, beside the per-currency rows. */
  const withTotal = <T extends Counters>(row: T) => ({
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
  const members = await db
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
  const ids = members.map((member) => member.id);
  const analytics = createPostgresAnalyticsStore(db);
  const range = { from, to: input.now, partnerIds: ids };
  if (ids.length === 0) {
    return {
      from,
      to: input.now,
      days: input.days,
      reportCurrency: reportCurrencyLabel(report),
      totals: withTotal(emptyCounters()),
      daily: await analytics.dailyClicks(range),
      byProgram: [],
      byPartner: [],
      referrers: [],
      channels: [],
    };
  }

  const inRange = (column: typeof clicks.createdAt | typeof referrals.createdAt) =>
    and(gte(column, from), lt(column, new Date(input.now.getTime() + 1)));
  const [clickRows, customerRows, moneyRows, daily, referrers, channels] = await Promise.all([
    db
      .select({
        partnerId: clicks.partnerId,
        clicks: sql<number>`count(*)::int`,
        visits: sql<number>`(count(*) filter (where not ${clicks.isBot}))::int`,
      })
      .from(clicks)
      .where(
        and(inArray(clicks.partnerId, ids), inRange(clicks.createdAt), ne(clicks.source, "code")),
      )
      .groupBy(clicks.partnerId),
    db
      .select({ partnerId: referrals.partnerId, customers: sql<number>`count(*)::int` })
      .from(referrals)
      .where(and(inArray(referrals.partnerId, ids), inRange(referrals.createdAt)))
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
          gte(commissionEntries.createdAt, from),
          lt(commissionEntries.createdAt, new Date(input.now.getTime() + 1)),
          sql`${commissionEntries.state} <> 'void'`,
        ),
      )
      .groupBy(commissionEntries.partnerId, commissionEntries.currency),
    analytics.dailyClicks(range),
    analytics.topReferrers(range, 10),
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
          inRange(clicks.createdAt),
          ne(clicks.source, "code"),
          sql`${clicks.channel} is not null`,
        ),
      )
      .groupBy(clicks.channel)
      .orderBy(sql`count(*) desc`)
      .limit(20),
  ]);

  const perPartner = new Map(ids.map((id) => [id, emptyCounters()]));
  for (const row of clickRows) {
    const counters = perPartner.get(row.partnerId);
    if (counters) {
      counters.clicks = row.clicks;
      counters.visits = row.visits;
    }
  }
  for (const row of customerRows) {
    const counters = perPartner.get(row.partnerId);
    if (counters) counters.customers = row.customers;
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

  const totals = emptyCounters();
  const programsById = new Map<string, Counters & { id: string; name: string }>();
  const byPartner = members.map((member) => {
    const counters = perPartner.get(member.id) ?? emptyCounters();
    addCounters(totals, counters);
    const program = programsById.get(member.programId) ?? {
      id: member.programId,
      name: member.programName,
      ...emptyCounters(),
    };
    addCounters(program, counters);
    programsById.set(member.programId, program);
    return { id: member.id, name: member.name, programName: member.programName, ...counters };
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
