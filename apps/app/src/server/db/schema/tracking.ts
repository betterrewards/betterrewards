import { sql } from "drizzle-orm";
import { boolean, index, jsonb, pgEnum, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { partners, promotionCodes } from "./partners";

export const clickSource = pgEnum("click_source", ["snippet", "short_link", "code"]);

/**
 * One row per tracked click. The id (`clk_...`) is what the SDK writes into Stripe; its
 * timestamp is ours, so the attribution window is enforced server-side. No raw IPs are stored.
 */
export const clicks = pgTable(
  "clicks",
  {
    id: text("id").primaryKey(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    source: clickSource("source").notNull(),
    landingUrl: text("landing_url"),
    referrer: text("referrer"),
    referrerHost: text("referrer_host"),
    /** The partner's own tag from the link (`br_ch`), such as `youtube`. */
    channel: text("channel"),
    country: text("country"),
    isBot: boolean("is_bot").notNull().default(false),
    /** HMAC of the client IP with a key derived from AUTH_SECRET; for de-duplication only. */
    ipHash: text("ip_hash"),
    createdAt: createdAt(),
  },
  (table) => [
    index("clicks_partner_created_idx").on(table.partnerId, table.createdAt),
    index("clicks_created_idx").on(table.createdAt),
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
    id: text("id").primaryKey(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    customerKey: text("customer_key").notNull().unique(),
    source: referralSource("source").notNull(),
    clickId: text("click_id").references(() => clicks.id, { onDelete: "set null" }),
    promotionCodeId: text("promotion_code_id").references(() => promotionCodes.id, {
      onDelete: "set null",
    }),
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("referrals_partner_created_idx").on(table.partnerId, table.createdAt),
    index("referrals_next_sync_idx")
      .on(table.nextSyncAt)
      .where(sql`${table.nextSyncAt} is not null`),
  ],
);

export const stripeEventStatus = pgEnum("stripe_event_status", [
  "received",
  "processed",
  "ignored",
  "failed",
]);

/**
 * Idempotency record for every verified Stripe webhook delivery (PK = Stripe event id).
 * The route only inserts and enqueues; the worker processes and then clears `payload`
 * so customer data from Stripe is not retained.
 */
export const stripeEvents = pgTable(
  "stripe_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    livemode: boolean("livemode").notNull(),
    objectId: text("object_id"),
    status: stripeEventStatus("status").notNull().default("received"),
    payload: jsonb("payload"),
    /** What processing decided (attribution, earning or skip reason), for the event log. */
    outcome: jsonb("outcome"),
    error: text("error"),
    stripeCreatedAt: timestamptz("stripe_created_at").notNull(),
    receivedAt: timestamptz("received_at").notNull().defaultNow(),
    processedAt: timestamptz("processed_at"),
  },
  (table) => [
    index("stripe_events_status_idx")
      .on(table.status, table.receivedAt)
      .where(sql`${table.status} in ('received', 'failed')`),
    index("stripe_events_object_id_idx").on(table.objectId),
  ],
);
