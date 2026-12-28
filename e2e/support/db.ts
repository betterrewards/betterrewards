import { and, asc, count, desc, eq, inArray, isNotNull, like, min, sql } from "drizzle-orm";
import { createDatabase, type Database } from "../../apps/app/src/server/db/index";
import {
  auditEvents,
  billingEvents,
  billingProviderConfigs,
  billingProviderPlatforms,
  clicks,
  commissionEntries,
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
  users,
  webProducts,
} from "../../apps/app/src/server/db/schema/index";

// Typed reads of the app's database for the e2e suites: the questions every run asks (ledger,
// events, counts), on the app's own Drizzle schema, so a renamed table or column fails
// `pnpm typecheck` instead of a live run. One-off reads stay in the spec that needs them.

export type { Database };

export function connect(url: string): Database {
  return createDatabase(url, { max: 2 });
}

const total = async (query: Promise<{ value: number }[]>) => (await query)[0]?.value ?? 0;

type Provider = (typeof billingEvents.$inferSelect)["provider"];

const ledgerLine = sql<string>`${commissionEntries.kind} || ' ' || ${commissionEntries.amount} || ' ' || ${commissionEntries.state} || coalesce(' ' || ${commissionEntries.voidReason}, '')`;

/** "kind amount state [reason]" rows of the referrals matching `where`, oldest first. */
async function ledgerLines(db: Database, where: ReturnType<typeof eq>) {
  const rows = await db
    .select({ line: ledgerLine })
    .from(commissionEntries)
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .where(where)
    .orderBy(asc(commissionEntries.createdAt), asc(commissionEntries.id));
  return rows.map((row) => row.line);
}

/** Ledger lines of a customer's referral. */
export const ledgerTextForCustomer = (db: Database, customerKey: string) =>
  ledgerLines(db, eq(referrals.customerKey, customerKey));

/** Ledger lines of the referral a click created. */
export const ledgerTextForClick = (db: Database, clickId: string) =>
  ledgerLines(db, eq(referrals.clickId, clickId));

/** The recorded outcome of a processed provider event, or null until processed. */
export async function processedEventOutcome(
  db: Database,
  provider: Provider,
  type: string,
  objectId: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({ outcome: billingEvents.outcome })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, provider),
        eq(billingEvents.eventType, type),
        eq(billingEvents.objectId, objectId),
        eq(billingEvents.status, "processed"),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { outcome } = row;
  return typeof outcome === "object" && outcome !== null && !Array.isArray(outcome)
    ? Object.fromEntries(Object.entries(outcome))
    : {};
}

/**
 * The `result` of every processed event of this type for one object, in arrival order. A
 * provider may send the same event type more than once for an object (Stripe sends several
 * charge.refund.updated for one refund), each with its own outcome.
 */
export async function processedEventResults(
  db: Database,
  provider: Provider,
  type: string,
  objectId: string,
): Promise<string[]> {
  const rows = await db
    .select({ result: sql<string | null>`${billingEvents.outcome}->>'result'` })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, provider),
        eq(billingEvents.eventType, type),
        eq(billingEvents.objectId, objectId),
        eq(billingEvents.status, "processed"),
      ),
    )
    .orderBy(asc(billingEvents.receivedAt));
  return rows.flatMap(({ result }) => (result === null ? [] : [result]));
}

/** When the provider says an event happened. */
export async function providerCreatedAtForEvent(
  db: Database,
  provider: Provider,
  type: string,
  objectId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ at: billingEvents.providerCreatedAt })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, provider),
        eq(billingEvents.eventType, type),
        eq(billingEvents.objectId, objectId),
      ),
    );
  return row?.at ?? null;
}

/**
 * A referral's processed events (those whose outcome names it), optionally only of one event
 * type and with these outcome fields.
 */
export const processedEventCount = (
  db: Database,
  provider: Provider,
  referralId: string,
  match: { eventType?: string; outcome?: Record<string, string> } = {},
) =>
  total(
    db
      .select({ value: count() })
      .from(billingEvents)
      .where(
        and(
          eq(billingEvents.provider, provider),
          eq(billingEvents.status, "processed"),
          sql`${billingEvents.outcome}->>'referralId' = ${referralId}`,
          match.eventType ? eq(billingEvents.eventType, match.eventType) : undefined,
          ...Object.entries(match.outcome ?? {}).map(
            ([key, value]) => sql`${billingEvents.outcome}->>${key} = ${value}`,
          ),
        ),
      ),
  );

/** The first commission's revenue for the referral a click made (what the rate applies to). */
export async function commissionableRevenueForClick(db: Database, clickId: string) {
  const [row] = await db
    .select({ revenue: commissionEntries.commissionableRevenue })
    .from(commissionEntries)
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .where(eq(referrals.clickId, clickId))
    .orderBy(asc(commissionEntries.createdAt))
    .limit(1);
  return row?.revenue ?? null;
}

/** Event types of a referral's subscription (by its original transaction id), in arrival order. */
export async function subscriptionEventTypes(
  db: Database,
  provider: Provider,
  referralId: string,
): Promise<string[]> {
  const ofReferral = db
    .select({ id: billingEvents.originalTransactionId })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, provider),
        sql`${billingEvents.outcome}->>'referralId' = ${referralId}`,
      ),
    );
  const rows = await db
    .select({ type: billingEvents.eventType })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, provider),
        inArray(billingEvents.originalTransactionId, ofReferral),
      ),
    )
    .orderBy(asc(billingEvents.receivedAt));
  return rows.map((row) => row.type);
}

/** How many of a provider's events the instance failed to process. */
export const failedEventCount = (db: Database, provider: Provider) =>
  total(
    db
      .select({ value: count() })
      .from(billingEvents)
      .where(and(eq(billingEvents.provider, provider), eq(billingEvents.status, "failed"))),
  );

export async function programIdByName(db: Database, name: string): Promise<string | null> {
  const [row] = await db.select({ id: programs.id }).from(programs).where(eq(programs.name, name));
  return row?.id ?? null;
}

export async function programStatusById(db: Database, programId: string) {
  const [row] = await db
    .select({ status: programs.status })
    .from(programs)
    .where(eq(programs.id, programId));
  return row?.status ?? null;
}

/** The coupon a program's discount made in its payment provider. */
export async function programCouponId(db: Database, name: string): Promise<string | null> {
  const [row] = await db
    .select({ couponId: programs.couponId })
    .from(programs)
    .where(eq(programs.name, name));
  return row?.couponId ?? null;
}

/** The coupons of the programs whose name starts with the run prefix. */
export async function programCouponIdsByNamePrefix(db: Database, prefix: string) {
  const rows = await db
    .select({ couponId: programs.couponId })
    .from(programs)
    .where(and(like(programs.name, `${prefix}%`), isNotNull(programs.couponId)));
  return rows.flatMap((row) => (row.couponId ? [row.couponId] : []));
}

export async function firstProgramSlug(db: Database): Promise<string | null> {
  const [row] = await db.select({ slug: programs.slug }).from(programs).limit(1);
  return row?.slug ?? null;
}

export async function webProductExists(db: Database, productId: string): Promise<boolean> {
  return (
    (await total(
      db.select({ value: count() }).from(webProducts).where(eq(webProducts.id, productId)),
    )) > 0
  );
}

/** The approved partner with this email in a program. */
export async function partnerIdByEmail(
  db: Database,
  email: string,
  programId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: partners.id })
    .from(partners)
    .where(
      and(
        eq(partners.email, email),
        eq(partners.programId, programId),
        eq(partners.status, "approved"),
      ),
    );
  return row?.id ?? null;
}

export async function partnerStatusByEmail(db: Database, email: string) {
  const [row] = await db
    .select({ status: partners.status })
    .from(partners)
    .where(eq(partners.email, email));
  return row?.status ?? null;
}

/** A partner's ?via= code. */
export async function referralCodeForPartner(db: Database, partnerId: string) {
  const [row] = await db
    .select({ code: referralCodes.code })
    .from(referralCodes)
    .where(eq(referralCodes.partnerId, partnerId))
    .limit(1);
  return row?.code ?? null;
}

/** A partner's promotion code and its id in the payment provider. */
export async function promotionCodeForPartner(db: Database, partnerId: string) {
  const [row] = await db
    .select({ code: promotionCodes.code, externalId: promotionCodes.externalId })
    .from(promotionCodes)
    .where(eq(promotionCodes.partnerId, partnerId));
  return row ?? null;
}

export async function referralSourceForCustomer(db: Database, customerKey: string) {
  const [row] = await db
    .select({ source: referrals.source })
    .from(referrals)
    .where(eq(referrals.customerKey, customerKey));
  return row?.source ?? null;
}

export async function referralIdForClick(db: Database, clickId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: referrals.id })
    .from(referrals)
    .where(eq(referrals.clickId, clickId));
  return row?.id ?? null;
}

export async function clickSourceById(db: Database, clickId: string) {
  const [row] = await db
    .select({ source: clicks.source })
    .from(clicks)
    .where(eq(clicks.id, clickId));
  return row?.source ?? null;
}

export const referralCountForPartner = (db: Database, partnerId: string) =>
  total(db.select({ value: count() }).from(referrals).where(eq(referrals.partnerId, partnerId)));

export const referralCountForCustomer = (db: Database, customerKey: string) =>
  total(
    db.select({ value: count() }).from(referrals).where(eq(referrals.customerKey, customerKey)),
  );

export async function subscriptionStatusForReferral(db: Database, referralId: string) {
  const [row] = await db
    .select({ status: referrals.subscriptionStatus })
    .from(referrals)
    .where(eq(referrals.id, referralId));
  return row?.status ?? null;
}

/** A customer's referral: its subscription status and whether it has ended. */
export async function referralSubscriptionState(db: Database, customerKey: string) {
  const [row] = await db
    .select({ status: referrals.subscriptionStatus, endedAt: referrals.subscriptionEndedAt })
    .from(referrals)
    .where(eq(referrals.customerKey, customerKey));
  return row ? { status: row.status, ended: row.endedAt !== null } : null;
}

export const entryCountForPartner = (db: Database, partnerId: string) =>
  total(
    db
      .select({ value: count() })
      .from(commissionEntries)
      .where(eq(commissionEntries.partnerId, partnerId)),
  );

export const paidEntryCountForPartner = (db: Database, partnerId: string) =>
  total(
    db
      .select({ value: count() })
      .from(commissionEntries)
      .where(and(eq(commissionEntries.partnerId, partnerId), eq(commissionEntries.state, "paid"))),
  );

/** When a customer's first commission was recorded. */
export async function firstCommissionCreatedAt(db: Database, customerKey: string) {
  const [row] = await db
    .select({ at: min(commissionEntries.createdAt) })
    .from(commissionEntries)
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .where(eq(referrals.customerKey, customerKey));
  return row?.at ?? null;
}

export const payoutCountForPartner = (db: Database, partnerId: string) =>
  total(db.select({ value: count() }).from(payouts).where(eq(payouts.partnerId, partnerId)));

export async function latestPayoutBatchId(db: Database): Promise<string | null> {
  const [row] = await db
    .select({ id: payoutBatches.id })
    .from(payoutBatches)
    .orderBy(desc(payoutBatches.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/** The statuses of a batch's payouts. */
export async function payoutStatusForBatch(db: Database, batchId: string) {
  const rows = await db
    .select({ status: payouts.status })
    .from(payouts)
    .where(eq(payouts.batchId, batchId));
  return rows.map((row) => row.status);
}

export async function payoutIdForBatch(db: Database, batchId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: payouts.id })
    .from(payouts)
    .where(eq(payouts.batchId, batchId))
    .limit(1);
  return row?.id ?? null;
}

export const payeeDetailsCount = (db: Database) =>
  total(db.select({ value: count() }).from(payeeDetails));

export const auditEventCount = (db: Database, type: string) =>
  total(db.select({ value: count() }).from(auditEvents).where(eq(auditEvents.type, type)));

export const partnerProofCount = (db: Database) =>
  total(db.select({ value: count() }).from(partnerProofFiles));

export const clickCountForPartnerEmail = (db: Database, email: string) =>
  total(
    db
      .select({ value: count() })
      .from(clicks)
      .innerJoin(partners, eq(partners.id, clicks.partnerId))
      .where(eq(partners.email, email)),
  );

async function settingsRow(db: Database) {
  const [row] = await db.select().from(settings).limit(1);
  return row ?? null;
}

export const onboardingCompleted = async (db: Database) =>
  Boolean((await settingsRow(db))?.onboardingCompletedAt);

export const installVerified = async (db: Database) =>
  Boolean((await settingsRow(db))?.installVerifiedAt);

export const businessNameSetting = async (db: Database) =>
  (await settingsRow(db))?.businessName ?? null;

/** What partners see of the product besides its name and website. */
export async function brandProfile(db: Database) {
  const row = await settingsRow(db);
  return {
    about: row?.about ?? null,
    contactEmail: row?.contactEmail ?? null,
    logoUrl: row?.logoUrl ?? null,
  };
}

/** Payout day and minimums (failure diagnostics). */
export async function payoutSettings(db: Database) {
  const row = await settingsRow(db);
  return { payoutDay: row?.payoutDay ?? null, payoutMinimums: row?.payoutMinimums ?? null };
}

export async function userOnboardingCompleted(db: Database, email: string) {
  const [row] = await db
    .select({ at: users.onboardingCompletedAt })
    .from(users)
    .where(eq(users.email, email));
  return Boolean(row?.at);
}

/** The platforms a billing provider was saved with, in the order saved. */
export async function providerPlatforms(db: Database, provider: Provider) {
  const [row] = await db
    .select({ platforms: billingProviderPlatforms.platforms })
    .from(billingProviderPlatforms)
    .where(eq(billingProviderPlatforms.provider, provider));
  return row?.platforms ?? null;
}

export async function providerEnabled(db: Database, provider: Provider) {
  const [row] = await db
    .select({ enabled: billingProviderConfigs.enabled })
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.provider, provider));
  return row?.enabled ?? null;
}

/** A string value of a billing provider's saved (non-secret) config. */
export async function providerConfigValue(db: Database, provider: Provider, key: string) {
  const [row] = await db
    .select({ config: billingProviderConfigs.config })
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.provider, provider));
  const value = row?.config[key];
  return typeof value === "string" ? value : null;
}

/** The enabled billing providers, by name. */
export async function enabledProviders(db: Database) {
  const rows = await db
    .select({ provider: billingProviderConfigs.provider })
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.enabled, true))
    .orderBy(asc(billingProviderConfigs.provider));
  return rows.map((row) => row.provider);
}

/** Commission totals by partner, kind and state (failure diagnostics). */
export async function commissionSummary(db: Database) {
  return db
    .select({
      partner: partners.name,
      kind: commissionEntries.kind,
      state: commissionEntries.state,
      amount: sql<number>`sum(${commissionEntries.amount})::int`,
    })
    .from(commissionEntries)
    .innerJoin(partners, eq(partners.id, commissionEntries.partnerId))
    .groupBy(partners.name, commissionEntries.kind, commissionEntries.state)
    .orderBy(asc(partners.name));
}

/** Every event of a provider with its outcome (failure diagnostics). */
export async function providerEvents(db: Database, provider: Provider) {
  return db
    .select({
      type: billingEvents.eventType,
      status: billingEvents.status,
      outcome: billingEvents.outcome,
      error: billingEvents.error,
    })
    .from(billingEvents)
    .where(eq(billingEvents.provider, provider))
    .orderBy(asc(billingEvents.receivedAt));
}

/** Every commission with its click (failure diagnostics). */
export async function commissionsWithClicks(db: Database) {
  return db
    .select({
      clickId: referrals.clickId,
      kind: commissionEntries.kind,
      state: commissionEntries.state,
      amount: commissionEntries.amount,
    })
    .from(commissionEntries)
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .orderBy(asc(commissionEntries.createdAt));
}

/** "kind amount currency state [reason] paymentKey" rows of the referral a click made. */
export async function ledgerDetailForClick(db: Database, clickId: string): Promise<string[]> {
  const rows = await db
    .select({
      kind: commissionEntries.kind,
      amount: commissionEntries.amount,
      currency: commissionEntries.currency,
      state: commissionEntries.state,
      voidReason: commissionEntries.voidReason,
      paymentKey: commissionEntries.paymentKey,
    })
    .from(commissionEntries)
    .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
    .where(eq(referrals.clickId, clickId))
    .orderBy(asc(commissionEntries.createdAt), asc(commissionEntries.id));
  return rows.map((row) =>
    [row.kind, row.amount, row.currency, row.state, row.voidReason, row.paymentKey ?? ""]
      .filter((part) => part !== null)
      .join(" "),
  );
}

/** The referral a click made: its subscription status and whether it has ended. */
export async function referralStateForClick(db: Database, clickId: string) {
  const [row] = await db
    .select({
      status: referrals.subscriptionStatus,
      endedAt: referrals.subscriptionEndedAt,
      customerKey: referrals.customerKey,
    })
    .from(referrals)
    .where(eq(referrals.clickId, clickId));
  return row
    ? { status: row.status, ended: row.endedAt !== null, customerKey: row.customerKey }
    : null;
}

export const referralCountForClick = (db: Database, clickId: string) =>
  total(db.select({ value: count() }).from(referrals).where(eq(referrals.clickId, clickId)));

/** The state (and void reason) of the commission recorded for a payment. */
export async function entryStateByPaymentKey(db: Database, paymentKey: string) {
  const [row] = await db
    .select({ state: commissionEntries.state, voidReason: commissionEntries.voidReason })
    .from(commissionEntries)
    .where(eq(commissionEntries.paymentKey, paymentKey));
  return row ?? null;
}
