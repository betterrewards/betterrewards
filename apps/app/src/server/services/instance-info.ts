import { isProgramOpen, nextPayoutDate, type PayeeMethod } from "@betterrewards/core";
import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  sql,
  sum,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { alias } from "drizzle-orm/pg-core";
import { partnerShortLink, partnerViaLink } from "../../lib/links";
import { API_PAYOUT_PROVIDERS, payeeMethodsFor } from "../../lib/payout-channels";
import type {
  BillingMode,
  BillingPlatform,
  BillingProvider,
  PayoutProvider,
  ProductProfile,
} from "../../lib/provider-ids";
import { utcDay } from "../analytics/postgres-store";
import type { BillingConnectorEnv } from "../billing/connectors";
import { billingConnectors, readBillingConnections } from "../billing/connectors";
import { readBillingPlatformsMap } from "../billing/platforms";
import type { Database } from "../db/index";
import {
  clickDaily,
  commissionEntries,
  partners,
  payeeDetails,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  sessions,
  settings,
  users,
} from "../db/schema/index";
import { getEnabledPayoutProviders, type PayoutProviderEnv } from "../payout-providers/registry";
import { resolveProviderEnv } from "../provider-env";
import { type AppPlatform, shortLinkApps } from "./app-links";
import { liveDiscountProgramIds, shownDiscountBps } from "./discount-live";
import { balances } from "./ledger";
import { isPayoutReady } from "./partner-nav";
import { type EffectiveTerms, effectiveTerms } from "./terms";
import { analyticsFrom } from "./analytics";
import { liveTrackingDomain } from "./tracking-domain";

// What this instance is and how it is doing, read for its Admin API (server/api) and its own
// public pages: the product from Settings, verified capabilities, program terms, daily counts
// and one partner account's summary. Never customer PII, provider ids or payout details.

const DAY_MS = 24 * 60 * 60 * 1000;

/** The product from Settings, as entered; the host name stands in for a missing name. */
export function productProfileFromSettings(
  row:
    | {
        businessName?: string | null;
        websiteUrl?: string | null;
        logoUrl?: string | null;
        tagline?: string | null;
        about?: string | null;
        audiences?: string[];
      }
    | undefined,
  appUrl: string,
): ProductProfile {
  return {
    name: row?.businessName?.trim() || new URL(appUrl).hostname,
    websiteUrl: row?.websiteUrl?.trim() || null,
    logoUrl: row?.logoUrl?.trim() || null,
    tagline: row?.tagline?.trim() || null,
    about: row?.about?.trim() || null,
    audiences: row?.audiences ?? [],
  };
}

export type BillingIntegration = {
  provider: BillingProvider;
  mode: BillingMode;
  verified: boolean;
  platforms: BillingPlatform[];
};

export type InstanceCapabilities = {
  billing: BillingIntegration[];
  tracking: {
    webSnippetVerified: boolean;
    webAttributionVerified: boolean;
    /** The site origin the snippet was last seen running on, when the install check passed. */
    verifiedOrigin: string | null;
  };
  payouts: {
    methods: PayeeMethod[];
    automatedProviders: PayoutProvider[];
    payoutDay: number | null;
  };
  autoApprovePartners: boolean;
};

export type CapabilitiesEnv = Partial<BillingConnectorEnv & PayoutProviderEnv>;

/**
 * When the owner or an admin last used the console: a session's updated_at moves once a day while
 * it is in use. Null when no such session is left.
 */
export async function readLastAdminActiveAt(db: Database): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(sessions.updatedAt) })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(inArray(users.role, ["owner", "admin"]));
  return row?.at ?? null;
}

/**
 * Verified integration and payout capabilities, derived only from configured providers and the
 * install checks, so whoever reads them sees what the instance really supports.
 */
export async function instanceCapabilities(
  db: Database,
  env: CapabilitiesEnv = {},
): Promise<InstanceCapabilities> {
  const fullEnv = env.AUTH_SECRET ? resolveProviderEnv(env.AUTH_SECRET, env) : null;
  const [[config], clickReferralCount, platforms, connections, enabledPayouts] = await Promise.all([
    db.select().from(settings).limit(1),
    db.$count(referrals, eq(referrals.source, "click")),
    readBillingPlatformsMap(db),
    readBillingConnections(db, fullEnv),
    getEnabledPayoutProviders(db, fullEnv),
  ]);

  const billing: BillingIntegration[] = billingConnectors().flatMap((connector) => {
    const connection = connections[connector.id];
    return connection.connected
      ? [
          {
            provider: connector.id,
            mode: connection.mode,
            verified: connection.verified,
            platforms: platforms[connector.id],
          },
        ]
      : [];
  });

  return {
    billing,
    tracking: {
      webSnippetVerified: Boolean(config?.installVerifiedAt) || clickReferralCount > 0,
      webAttributionVerified: Boolean(config?.attributionVerifiedAt) || clickReferralCount > 0,
      verifiedOrigin: config?.installVerifiedAt ? (config.installVerifiedOrigin ?? null) : null,
    },
    payouts: {
      methods: [...payeeMethodsFor(enabledPayouts)],
      automatedProviders: API_PAYOUT_PROVIDERS.filter((provider) => enabledPayouts[provider]),
      payoutDay: config?.payoutDay ?? null,
    },
    autoApprovePartners: Boolean(config?.autoApprovePartners),
  };
}

export type ProgramTerms = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: "active" | "archived";
  /** Active and not past its end date. */
  open: boolean;
  /** Discoverable without the join link (see isProgramDiscoverable). */
  listed: boolean;
  endsAt: string | null;
  rate: { type: "percent"; bps: number } | { type: "flat"; amount: number; currency: string };
  duration:
    | { kind: "first_payment" }
    | { kind: "fixed_months"; months: number }
    | { kind: "lifetime" };
  holdDays: number;
  attributionWindowDays: number;
  /** A customer discount checkout can give today, in basis points. */
  discountBps: number | null;
  appStoreOffer: boolean;
  googlePlayOffer: boolean;
  /** Where partners send traffic. */
  landingUrl: string;
  /** The public join page on this instance. */
  joinUrl: string;
  createdAt: string;
  updatedAt: string;
};

/** Every program (archived ones too), oldest first, with the terms a partner signs up for. */
export async function programTerms(
  db: Database,
  appUrl: string,
  now = new Date(),
): Promise<ProgramTerms[]> {
  const rows = await db.select().from(programs).orderBy(asc(programs.createdAt), asc(programs.id));
  const liveDiscounts = await liveDiscountProgramIds(db, rows);
  return rows.map((program) => ({
    id: program.id,
    slug: program.slug,
    name: program.name,
    description: program.description,
    status: program.status,
    open: isProgramOpen({ status: program.status, endsAt: program.endsAt }, now),
    listed: program.listed,
    endsAt: program.endsAt?.toISOString() ?? null,
    rate:
      program.rateType === "percent"
        ? { type: "percent", bps: program.rateBps ?? 0 }
        : {
            type: "flat",
            amount: program.rateAmount ?? 1,
            currency: program.rateCurrency ?? "usd",
          },
    duration:
      program.durationKind === "fixed_months"
        ? { kind: "fixed_months", months: program.durationMonths ?? 1 }
        : { kind: program.durationKind },
    holdDays: program.holdDays,
    attributionWindowDays: program.attributionWindowDays,
    discountBps: shownDiscountBps(program, liveDiscounts),
    appStoreOffer: Boolean(program.appStoreOfferId?.trim()),
    googlePlayOffer: Boolean(program.googlePlayOfferId?.trim()),
    landingUrl: program.destinationUrl,
    joinUrl: new URL(`/join/${encodeURIComponent(program.slug)}`, appUrl).toString(),
    createdAt: program.createdAt.toISOString(),
    updatedAt: program.updatedAt.toISOString(),
  }));
}

export type DailyReport = {
  day: string;
  clicks: number;
  referrals: number;
  activePartners: number;
  /** Per currency, minor units. revenue and revenue_reversed are commissionable revenue, both >= 0. */
  commissions: {
    currency: string;
    earned: number;
    paid: number;
    revenue: number;
    revenue_reversed: number;
  }[];
};

/** Counts for one UTC day. No row-level data. Money leaves out test payments. */
export async function dailyReport(db: Database, day: Date): Promise<DailyReport> {
  const periodStart = new Date(`${utcDay(day)}T00:00:00.000Z`);
  const periodEnd = new Date(periodStart.getTime() + DAY_MS);
  const inPeriod = (column: AnyPgColumn) => and(gte(column, periodStart), lt(column, periodEnd));
  const real = eq(commissionEntries.test, false);
  const reversedEarning = alias(commissionEntries, "reversed_earning");

  const [[clickCount], [referralCount], active, earned, paid, revenueRows, reversalRows, voided] =
    await Promise.all([
      db
        .select({ n: sql<number>`coalesce(sum(${clickDaily.visits}), 0)::int` })
        .from(clickDaily)
        .where(eq(clickDaily.day, utcDay(periodStart))),
      db.select({ n: count() }).from(referrals).where(inPeriod(referrals.createdAt)),
      db.execute<{ n: number }>(sql`
        select count(distinct partner_id)::int as n from (
          select partner_id from ${clickDaily} where ${clickDaily.day} = ${utcDay(periodStart)} and (${clickDaily.visits} > 0 or ${clickDaily.codeEntries} > 0)
          union select partner_id from ${referrals} where ${referrals.createdAt} >= ${periodStart} and ${referrals.createdAt} < ${periodEnd}
        ) p`),
      db
        .select({ currency: commissionEntries.currency, total: sum(commissionEntries.amount) })
        .from(commissionEntries)
        .where(
          and(real, eq(commissionEntries.kind, "earning"), inPeriod(commissionEntries.createdAt)),
        )
        .groupBy(commissionEntries.currency),
      db
        .select({ currency: commissionEntries.currency, total: sum(commissionEntries.amount) })
        .from(commissionEntries)
        .where(and(real, isNotNull(commissionEntries.paidAt), inPeriod(commissionEntries.paidAt)))
        .groupBy(commissionEntries.currency),
      db
        .select({
          currency: commissionEntries.currency,
          total: sum(commissionEntries.commissionableRevenue),
        })
        .from(commissionEntries)
        .where(
          and(real, eq(commissionEntries.kind, "earning"), inPeriod(commissionEntries.createdAt)),
        )
        .groupBy(commissionEntries.currency),
      db
        .select({
          currency: commissionEntries.currency,
          amount: commissionEntries.amount,
          earningAmount: reversedEarning.amount,
          earningRevenue: reversedEarning.commissionableRevenue,
        })
        .from(commissionEntries)
        .innerJoin(reversedEarning, eq(reversedEarning.id, commissionEntries.reversesEntryId))
        .where(
          and(real, eq(commissionEntries.kind, "reversal"), inPeriod(commissionEntries.createdAt)),
        ),
      db
        .select({
          id: commissionEntries.id,
          currency: commissionEntries.currency,
          amount: commissionEntries.amount,
          commissionableRevenue: commissionEntries.commissionableRevenue,
        })
        .from(commissionEntries)
        .where(
          and(
            real,
            eq(commissionEntries.kind, "earning"),
            eq(commissionEntries.state, "void"),
            inPeriod(commissionEntries.voidedAt),
          ),
        ),
    ]);

  // A reversal counts its share of the earning's commissionable revenue on the day the reversal
  // was recorded. A voided earning counts its revenue less the reversals already counted for it,
  // so a partial reversal followed by a void is not counted twice.
  const reversedByCurrency = new Map<string, number>();
  const addReversed = (currency: string, amount: number) => {
    reversedByCurrency.set(currency, (reversedByCurrency.get(currency) ?? 0) + amount);
  };
  for (const row of reversalRows) {
    const converted =
      row.earningAmount && row.earningRevenue
        ? Math.round((row.earningRevenue * -row.amount) / row.earningAmount)
        : 0;
    addReversed(row.currency, Math.max(0, converted));
  }
  const voidedById = new Map(voided.map((row) => [row.id, row]));
  const alreadyReversed = new Map<string, number>();
  if (voided.length > 0) {
    const priorReversals = await db
      .select({
        earningId: commissionEntries.reversesEntryId,
        amount: commissionEntries.amount,
      })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "reversal"),
          inArray(
            commissionEntries.reversesEntryId,
            voided.map((row) => row.id),
          ),
          lt(commissionEntries.createdAt, periodEnd),
        ),
      );
    for (const row of priorReversals) {
      const earning = row.earningId ? voidedById.get(row.earningId) : undefined;
      if (!earning) continue;
      const converted = Math.round(
        ((earning.commissionableRevenue ?? 0) * -row.amount) / earning.amount,
      );
      alreadyReversed.set(
        earning.id,
        (alreadyReversed.get(earning.id) ?? 0) + Math.max(0, converted),
      );
    }
    for (const earning of voided) {
      const remainder = Math.max(
        0,
        (earning.commissionableRevenue ?? 0) - (alreadyReversed.get(earning.id) ?? 0),
      );
      addReversed(earning.currency, remainder);
    }
  }

  const currencies = [
    ...new Set(
      [...earned, ...paid, ...revenueRows, ...reversalRows, ...voided].map((row) => row.currency),
    ),
  ].toSorted();
  const amount = (rows: typeof earned, currency: string) =>
    Math.max(0, Number(rows.find((row) => row.currency === currency)?.total ?? 0));
  return {
    day: utcDay(periodStart),
    clicks: clickCount?.n ?? 0,
    referrals: referralCount?.n ?? 0,
    activePartners: active.rows[0]?.n ?? 0,
    commissions: currencies.map((currency) => ({
      currency,
      earned: amount(earned, currency),
      paid: amount(paid, currency),
      revenue: amount(revenueRows, currency),
      revenue_reversed: Math.max(0, reversedByCurrency.get(currency) ?? 0),
    })),
  };
}

export type PartnerListItem = {
  id: string;
  programId: string;
  email: string;
  name: string;
  status: "pending" | "approved" | "rejected" | "suspended";
  externalId: string | null;
  source: string | null;
  sourceRef: string | null;
  left: boolean;
  createdAt: string;
  updatedAt: string;
  /** Lifetime counts, no amounts. */
  stats: {
    referrals: number;
    activeCustomers: number;
    approvedCommissions: number;
    voidedCommissions: number;
  };
};

/**
 * One page of partner memberships, ordered by last change (then id) so a reader can follow
 * changes with `updatedSince` and the returned cursor.
 */
export async function listPartnerMemberships(
  db: Database,
  input: {
    source?: string;
    programId?: string;
    email?: string;
    updatedSince?: Date;
    /** From the previous page. */
    cursor?: { updatedAt: Date; id: string };
    limit: number;
  },
): Promise<{ partners: PartnerListItem[]; nextCursor: { updatedAt: Date; id: string } | null }> {
  const after = input.cursor;
  // Compared at millisecond precision, the precision a cursor carries.
  const changedAt = sql`date_trunc('milliseconds', ${partners.updatedAt})`;
  const rows = await db
    .select()
    .from(partners)
    .where(
      and(
        input.source ? eq(partners.source, input.source) : undefined,
        input.programId ? eq(partners.programId, input.programId) : undefined,
        input.email ? sql`lower(${partners.email}) = ${input.email.toLowerCase()}` : undefined,
        input.updatedSince ? gte(partners.updatedAt, input.updatedSince) : undefined,
        after ? sql`(${changedAt}, ${partners.id}) > (${after.updatedAt}, ${after.id})` : undefined,
      ),
    )
    .orderBy(asc(changedAt), asc(partners.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const ids = page.map((row) => row.id);
  const [customerRows, entryRows] = ids.length
    ? await Promise.all([
        db
          .select({
            partnerId: referrals.partnerId,
            referrals: count(),
            activeCustomers: count(
              sql`case when ${referrals.subscriptionEndedAt} is null then 1 end`,
            ),
          })
          .from(referrals)
          .where(inArray(referrals.partnerId, ids))
          .groupBy(referrals.partnerId),
        db
          .select({
            partnerId: commissionEntries.partnerId,
            approved: count(
              sql`case when ${commissionEntries.state} in ('approved', 'paid') then 1 end`,
            ),
            voided: count(sql`case when ${commissionEntries.state} = 'void' then 1 end`),
          })
          .from(commissionEntries)
          .where(
            and(inArray(commissionEntries.partnerId, ids), eq(commissionEntries.kind, "earning")),
          )
          .groupBy(commissionEntries.partnerId),
      ])
    : [[], []];
  const customers = new Map(customerRows.map((row) => [row.partnerId, row]));
  const entries = new Map(entryRows.map((row) => [row.partnerId, row]));
  const last = page.at(-1);
  return {
    partners: page.map((row) => ({
      id: row.id,
      programId: row.programId,
      email: row.email,
      name: row.name,
      status: row.status,
      externalId: row.externalId,
      source: row.source,
      sourceRef: row.sourceRef,
      left: row.leftAt !== null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      stats: {
        referrals: customers.get(row.id)?.referrals ?? 0,
        activeCustomers: customers.get(row.id)?.activeCustomers ?? 0,
        approvedCommissions: entries.get(row.id)?.approved ?? 0,
        voidedCommissions: entries.get(row.id)?.voided ?? 0,
      },
    })),
    nextCursor:
      rows.length > input.limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
  };
}

export type MembershipSummary = {
  partnerId: string;
  programId: string;
  programName: string;
  status: "pending" | "approved" | "rejected" | "suspended";
  statusReason: string | null;
  programOpen: boolean;
  /** In force for this partner: their own or their group's before the program's. */
  terms: Pick<EffectiveTerms, "rate" | "duration" | "holdDays">;
  landingUrl: string;
  promoNotes: string | null;
  discountBps: number | null;
  referralCode: string | null;
  referralUrl: string | null;
  shortUrl: string | null;
  /** The phones `shortUrl` takes to the app or its store. */
  shortLinkApps: AppPlatform[];
  promotionCode: string | null;
  balances: { currency: string; pending: number; approved: number; paid: number }[];
  stats: { clicks30d: number; customers30d: number; clicksTotal: number; customersTotal: number };
  nextPayout: { currency: string; payable: number; minimum: number; ready: boolean }[];
  paidByMonth: { month: string; currency: string; amount: number }[];
};

export type PartnerAccountSummary = {
  hasPayee: boolean;
  nextPayoutOn: string | null;
  memberships: MembershipSummary[];
};

/**
 * A live summary of the partner account that holds `partnerId`: every program the same email
 * belongs to (and has not left). Null when there is no such membership.
 */
export async function partnerAccountSummary(
  db: Database,
  env: { TRACKING_DOMAIN?: string },
  partnerId: string,
  now = new Date(),
): Promise<PartnerAccountSummary | null> {
  const [anchor] = await db
    .select({ email: partners.email })
    .from(partners)
    .where(eq(partners.id, partnerId));
  if (!anchor) return null;
  const rows = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(sql`lower(${partners.email}) = ${anchor.email.toLowerCase()}`, isNull(partners.leftAt)),
    )
    .orderBy(asc(partners.createdAt));
  if (rows.length === 0) return null;

  const partnerIds = rows.map((row) => row.partner.id);
  const userIds = [
    ...new Set(rows.map((row) => row.partner.userId).filter((id): id is string => Boolean(id))),
  ];
  // The same 30 days as the partner's analytics, so both show the same numbers.
  const recentFrom = analyticsFrom(30, now);
  const recentUntil = new Date(now.getTime() + 1);
  const paidHistoryFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  const paidHistoryUntil = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const [
    codes,
    promos,
    payeeRows,
    configRows,
    clickRows,
    referralRows,
    processingRows,
    paidHistoryRows,
  ] = await Promise.all([
    db
      .select({
        partnerId: referralCodes.partnerId,
        code: referralCodes.code,
        disabledAt: referralCodes.disabledAt,
      })
      .from(referralCodes)
      .where(inArray(referralCodes.partnerId, partnerIds))
      .orderBy(asc(referralCodes.createdAt)),
    db
      .select({
        partnerId: promotionCodes.partnerId,
        code: promotionCodes.code,
        active: promotionCodes.active,
      })
      .from(promotionCodes)
      .where(inArray(promotionCodes.partnerId, partnerIds))
      .orderBy(asc(promotionCodes.createdAt)),
    userIds.length
      ? db
          .select({ userId: payeeDetails.userId })
          .from(payeeDetails)
          .where(inArray(payeeDetails.userId, userIds))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({
        payoutDay: settings.payoutDay,
        payoutMinimums: settings.payoutMinimums,
        shortLinkTemplate: settings.shortLinkTemplate,
        trackingDomain: settings.trackingDomain,
        trackingDomainVerifiedAt: settings.trackingDomainVerifiedAt,
        appStoreId: settings.appStoreId,
        androidPackageName: settings.androidPackageName,
      })
      .from(settings)
      .limit(1),
    db
      .select({
        partnerId: clickDaily.partnerId,
        clicks30d: sql<number>`coalesce(sum(${clickDaily.visits}) filter (where ${clickDaily.day} between ${utcDay(recentFrom)} and ${utcDay(now)}), 0)::int`,
        clicksTotal: sql<number>`sum(${clickDaily.visits})::int`,
      })
      .from(clickDaily)
      .where(inArray(clickDaily.partnerId, partnerIds))
      .groupBy(clickDaily.partnerId),
    db
      .select({
        partnerId: referrals.partnerId,
        customers30d: sql<number>`(count(*) filter (where ${referrals.createdAt} >= ${recentFrom} and ${referrals.createdAt} < ${recentUntil}))::int`,
        customersTotal: sql<number>`count(*)::int`,
      })
      .from(referrals)
      .where(inArray(referrals.partnerId, partnerIds))
      .groupBy(referrals.partnerId),
    db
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
      .groupBy(payouts.partnerId, payouts.currency),
    db
      .select({
        partnerId: payouts.partnerId,
        month: sql<string>`to_char(${payouts.paidAt} at time zone 'UTC', 'YYYY-MM')`,
        currency: payouts.currency,
        amount: sql<number>`sum(${payouts.amount})::bigint`.mapWith(Number),
      })
      .from(payouts)
      .where(
        and(
          inArray(payouts.partnerId, partnerIds),
          eq(payouts.status, "paid"),
          isNotNull(payouts.paidAt),
          gte(payouts.paidAt, paidHistoryFrom),
          lt(payouts.paidAt, paidHistoryUntil),
        ),
      )
      .groupBy(payouts.partnerId, sql`2`, payouts.currency)
      .orderBy(sql`2`, payouts.currency),
  ]);

  const payoutDay = configRows[0]?.payoutDay ?? null;
  const payoutMinimums = configRows[0]?.payoutMinimums ?? {};
  const shortLinkTemplate = configRows[0]?.shortLinkTemplate ?? null;
  const trackingDomain = liveTrackingDomain(env, configRows[0]);
  const nextPayoutOn = payoutDay ? nextPayoutDate(payoutDay, now).toISOString().slice(0, 10) : null;
  const stats = new Map(
    partnerIds.map((id) => [
      id,
      { clicks30d: 0, customers30d: 0, clicksTotal: 0, customersTotal: 0 },
    ]),
  );
  for (const row of clickRows) {
    const entry = stats.get(row.partnerId);
    if (entry) {
      entry.clicks30d = row.clicks30d;
      entry.clicksTotal = row.clicksTotal;
    }
  }
  for (const row of referralRows) {
    const entry = stats.get(row.partnerId);
    if (entry) {
      entry.customers30d = row.customers30d;
      entry.customersTotal = row.customersTotal;
    }
  }
  const processing = new Map(
    processingRows.map((row) => [`${row.partnerId}:${row.currency}`, row.amount]),
  );
  const paidByMonth = new Map<string, MembershipSummary["paidByMonth"]>();
  for (const row of paidHistoryRows) {
    const history = paidByMonth.get(row.partnerId) ?? [];
    history.push({ month: row.month, currency: row.currency, amount: row.amount });
    paidByMonth.set(row.partnerId, history);
  }

  const memberships: MembershipSummary[] = [];
  const [termsByPartner, liveDiscounts] = await Promise.all([
    effectiveTerms(db, partnerIds),
    liveDiscountProgramIds(
      db,
      rows.map((row) => row.program),
    ),
  ]);
  for (const { partner, program } of rows) {
    const terms = termsByPartner.get(partner.id);
    if (!terms) continue;
    const programOpen = isProgramOpen({ status: program.status, endsAt: program.endsAt }, now);
    const linkable = programOpen && partner.status === "approved";
    const activeCode = codes.find((c) => c.partnerId === partner.id && !c.disabledAt)?.code ?? null;
    const activePromo = promos.find((p) => p.partnerId === partner.id && p.active)?.code ?? null;
    let referralUrl: string | null = null;
    let shortUrl: string | null = null;
    if (activeCode && linkable) {
      referralUrl = partnerViaLink(program.destinationUrl, activeCode);
      shortUrl = partnerShortLink({ template: shortLinkTemplate, trackingDomain }, activeCode);
    }
    const partnerBalances = await balances(db, partner.id);
    memberships.push({
      partnerId: partner.id,
      programId: program.id,
      programName: program.name,
      status: partner.status,
      statusReason: partner.statusReason,
      programOpen,
      terms: { rate: terms.rate, duration: terms.duration, holdDays: terms.holdDays },
      landingUrl: program.destinationUrl,
      promoNotes: program.promoNotes,
      discountBps: shownDiscountBps(program, liveDiscounts),
      referralCode: linkable ? activeCode : null,
      referralUrl,
      shortUrl,
      shortLinkApps: shortUrl
        ? shortLinkApps({ appLinks: program.appLinks, trackingDomain, app: configRows[0] })
        : [],
      promotionCode: linkable ? activePromo : null,
      balances: partnerBalances.map((b) => ({
        currency: b.currency,
        pending: b.pending,
        approved: b.approved,
        paid: b.paid,
      })),
      stats: stats.get(partner.id) ?? {
        clicks30d: 0,
        customers30d: 0,
        clicksTotal: 0,
        customersTotal: 0,
      },
      nextPayout: partnerBalances.map((balance) => {
        const row = {
          currency: balance.currency,
          approved: balance.approved,
          processing: processing.get(`${partner.id}:${balance.currency}`) ?? 0,
        };
        return {
          currency: balance.currency,
          payable: Math.max(0, row.approved - row.processing),
          minimum: payoutMinimums[balance.currency] ?? 0,
          ready: isPayoutReady([row], payoutMinimums),
        };
      }),
      paidByMonth: paidByMonth.get(partner.id) ?? [],
    });
  }

  return { hasPayee: payeeRows.length > 0, nextPayoutOn, memberships };
}
