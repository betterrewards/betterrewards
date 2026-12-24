import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  foreignKey,
} from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { partners, promotionCodes } from "./partners";
import { tenantId, tenantReference, tenantScoped } from "./tenants";

export const clickSource = pgEnum("click_source", ["snippet", "short_link", "code"]);

/**
 * One row per tracked click. The id (`clk_...`) is what the SDK writes into Stripe; its
 * timestamp is ours, so the attribution window is enforced server-side. No IP is stored, hashed or not.
 */
export const clicks = pgTable(
  "clicks",
  {
    tenantId: tenantId(),
    id: text("id").notNull(),
    partnerId: text("partner_id").notNull(),
    code: text("code").notNull(),
    source: clickSource("source").notNull(),
    landingUrl: text("landing_url"),
    referrer: text("referrer"),
    referrerHost: text("referrer_host"),
    /** The partner's own tag from the link (`br_ch`), such as `youtube`. */
    channel: text("channel"),
    country: text("country"),
    isBot: boolean("is_bot").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    ...tenantScoped("clicks", table, table.createdAt),
    primaryKey({ columns: [table.id, table.tenantId] }),
    tenantReference("clicks_partner_fk", table, table.partnerId, partners).onDelete("cascade"),
    index("clicks_partner_created_idx").on(table.partnerId, table.createdAt),
    index("clicks_created_idx").on(table.createdAt),
  ],
);

/**
 * Clicks per partner and UTC day, counted as each click is recorded
 * (server/analytics/postgres-store.ts). Reports read these, never `clicks`.
 */
export const clickDaily = pgTable(
  "click_daily",
  {
    tenantId: tenantId(),
    partnerId: text("partner_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    /** Link clicks, bots included. */
    clicks: integer("clicks").notNull().default(0),
    /** Link clicks without bots. */
    visits: integer("visits").notNull().default(0),
    /** Codes entered by hand: attribution, not clicks. */
    codeEntries: integer("code_entries").notNull().default(0),
    /** The day's latest click or entered code. */
    lastClickAt: timestamptz("last_click_at").notNull(),
  },
  (table) => [
    ...tenantScoped("click_daily", table, table.day),
    primaryKey({ columns: [table.partnerId, table.day, table.tenantId] }),
    tenantReference("click_daily_partner_fk", table, table.partnerId, partners).onDelete("cascade"),
    index("click_daily_day_idx").on(table.day),
  ],
);

export const clickSourceKind = pgEnum("click_source_kind", ["referrer", "channel", "ad"]);

/**
 * Where a day's link clicks came from. `value` is the referring host (empty when the browser sent
 * none), the partner's own channel tag, or the paid-search parameters of the landing page. Each
 * kind keeps a limited number of values per partner and day; the rest count as `(other)`.
 */
export const clickSourcesDaily = pgTable(
  "click_sources_daily",
  {
    tenantId: tenantId(),
    partnerId: text("partner_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    kind: clickSourceKind("kind").notNull(),
    value: text("value").notNull(),
    /** Bots are counted for channels only. */
    clicks: integer("clicks").notNull().default(0),
    visits: integer("visits").notNull().default(0),
    /** `ad` only: the first landing page seen, without its query. */
    landingPage: text("landing_page"),
  },
  (table) => [
    ...tenantScoped("click_sources_daily", table, table.day),
    primaryKey({
      columns: [table.partnerId, table.day, table.kind, table.value, table.tenantId],
    }),
    tenantReference("click_sources_daily_partner_fk", table, table.partnerId, partners).onDelete(
      "cascade",
    ),
    index("click_sources_daily_ads_idx")
      .on(table.day)
      .where(sql`${table.kind} = 'ad'`),
  ],
);

export const referralSource = pgEnum("referral_source", ["click", "promotion_code", "manual"]);

/**
 * An attributed customer of any billing provider. Created on the first attributed checkout or
 * payment; every later payment of the customer resolves here, without cookies. `customer_key` is
 * the Stripe customer id, or a provider-prefixed key (`apple:…`, `gplay:…`, `rc:…`, `guest:…`).
 */
export const referrals = pgTable(
  "referrals",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    partnerId: text("partner_id").notNull(),
    customerKey: text("customer_key").notNull(),
    source: referralSource("source").notNull(),
    clickId: text("click_id"),
    promotionCodeId: text("promotion_code_id"),
    /** Latest known subscription status from customer.subscription.* events (display only). */
    subscriptionStatus: text("subscription_status"),
    /** Set by customer.subscription.deleted / EXPIRED: no further recurring earnings. */
    subscriptionEndedAt: timestamptz("subscription_ended_at"),
    /** Latest known period end (used for pull-based renewal checks & 60-day token expiry). */
    subscriptionExpiresAt: timestamptz("subscription_expires_at"),
    /** Next scheduled pull-based reconciliation timestamp (e.g. Google Play renewal check). */
    nextSyncAt: timestamptz("next_sync_at"),
    /** Root referral id along plan upgrade/downgrade chains (e.g. Google Play linkedPurchaseToken). */
    rootReferralId: text("root_referral_id"),
    /**
     * When an imported customer first paid on the old platform. The duration anchor (first
     * payment / fixed months) starts here when it is earlier than this instance's first
     * recorded earning, so an old customer is not paid as new again.
     */
    earnedSince: timestamptz("earned_since"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("referrals", table, table.createdAt),
    tenantReference("referrals_root_referral_fk", table, table.rootReferralId, table),
    tenantReference(
      "referrals_promotion_code_fk",
      table,
      table.promotionCodeId,
      promotionCodes,
    ).onDelete("set null"),
    tenantReference("referrals_click_fk", table, table.clickId, clicks).onDelete("set null"),
    unique("referrals_tenant_id_unique").on(table.tenantId, table.id),
    unique("referrals_customer_key_unique").on(table.customerKey, table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.partnerId],
      foreignColumns: [partners.tenantId, partners.id],
      name: "referrals_partner_fk",
    }),
    index("referrals_partner_created_idx").on(table.partnerId, table.createdAt),
    index("referrals_created_idx").on(table.createdAt),
    index("referrals_next_sync_idx")
      .on(table.nextSyncAt)
      .where(sql`${table.nextSyncAt} is not null`),
  ],
);

/**
 * The users a partner brought, as the app or the site identified them (`POST /api/track/identify`,
 * or a user id sent with a link or a code): one row per partner and account, written when the
 * account is bound to the partner's click, and never moved after. Counts for Analytics only: no
 * commission depends on it, and anyone can call the routes that write it.
 */
export const referredUsers = pgTable(
  "referred_users",
  {
    tenantId: tenantId(),
    partnerId: text("partner_id").notNull(),
    /** The app's own user id, trimmed and lower case: how bindings match accounts. */
    accountKey: text("account_key").notNull(),
    /** The click that brought the user; it caps how many users one click counts. */
    clickId: text("click_id"),
    firstSeenAt: timestamptz("first_seen_at").notNull().defaultNow(),
    /** When the app said this user signed up (`signup: true`), if it did while referred. */
    signedUpAt: timestamptz("signed_up_at"),
  },
  (table) => [
    ...tenantScoped("referred_users", table),
    tenantReference("referred_users_click_fk", table, table.clickId, clicks).onDelete("set null"),
    tenantReference("referred_users_partner_fk", table, table.partnerId, partners).onDelete(
      "cascade",
    ),
    primaryKey({ columns: [table.partnerId, table.accountKey] }),
    index("referred_users_partner_seen_idx").on(table.partnerId, table.firstSeenAt),
    index("referred_users_partner_signed_up_idx")
      .on(table.partnerId, table.signedUpAt)
      .where(sql`${table.signedUpAt} is not null`),
    index("referred_users_click_idx").on(table.clickId),
  ],
);
