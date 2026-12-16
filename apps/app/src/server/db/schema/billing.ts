import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { BILLING_PROVIDER_IDS, oneOf } from "./providers";
import { clicks } from "./tracking";

/**
 * Owner-configured billing providers (Stripe, App Store, Google Play Billing, RevenueCat).
 * Secrets are encrypted at rest with AES-256-GCM (HKDF from AUTH_SECRET).
 * Environment variables take precedence when present.
 */
export const billingProviderConfigs = pgTable(
  "billing_provider_configs",
  {
    provider: text("provider", { enum: BILLING_PROVIDER_IDS }).primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    mode: text("mode", { enum: ["sandbox", "live"] })
      .notNull()
      .default("sandbox"),
    /** Non-secret metadata: bundleId, keyId, issuerId, packageName, etc. */
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Encrypted JSON holding private keys / webhook signing secrets. */
    secretsEncrypted: text("secrets_encrypted"),
    updatedAt: updatedAt(),
  },
  (table) => [oneOf("billing_provider_configs_provider", table.provider, BILLING_PROVIDER_IDS)],
);

/**
 * Platforms each connected billing provider covers, chosen by the owner. Kept separate from
 * provider credentials so it can be edited even when credentials come from the environment.
 */
export const billingProviderPlatforms = pgTable(
  "billing_provider_platforms",
  {
    provider: text("provider", { enum: BILLING_PROVIDER_IDS }).primaryKey(),
    platforms: text("platforms")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    updatedAt: updatedAt(),
  },
  (table) => [oneOf("billing_provider_platforms_provider", table.provider, BILLING_PROVIDER_IDS)],
);

/**
 * Deduplication and audit log of every inbound billing event, for every provider. Ids are the
 * provider's, prefixed where they could collide (`apple:…`, `gplay:…`, `rc:…`; Stripe's `evt_…`).
 * Stores apply an event as it arrives (`billing/canonical.ts`); a connector with an `inbox`
 * (Stripe) records it with its `payload`, works it off a queue and clears the payload after.
 */
export const billingEvents = pgTable(
  "billing_events",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: BILLING_PROVIDER_IDS }).notNull(),
    eventType: text("event_type").notNull(),
    environment: text("environment").notNull().default("Production"),
    transactionId: text("transaction_id"),
    originalTransactionId: text("original_transaction_id"),
    status: text("status", { enum: ["received", "processed", "ignored", "failed"] })
      .notNull()
      .default("received"),
    outcome: jsonb("outcome"),
    error: text("error"),
    /** An inbox event's payload until it is processed; null after (no customer data is kept). */
    payload: jsonb("payload"),
    /** The provider object the event is about (Stripe: the invoice, charge, dispute…). */
    objectId: text("object_id"),
    /** When the provider says the event happened (Stripe orders retries by it). */
    providerCreatedAt: timestamptz("provider_created_at"),
    receivedAt: timestamptz("received_at").notNull().defaultNow(),
    processedAt: timestamptz("processed_at"),
    /**
     * For a refund: the payment it refunds. Stores do not order their deliveries, so a refund can
     * arrive before its payment; the payment's earning is reversed when it is recorded.
     */
    refundedPaymentKey: text("refunded_payment_key"),
    refundReason: text("refund_reason"),
    /** A partial refund's own amount, without tax; null for a whole refund. */
    refundAmountMinor: integer("refund_amount_minor"),
    /** True when the provider can later reverse this refund (e.g. Apple REFUND_REVERSED). */
    refundReversible: boolean("refund_reversible").notNull().default(false),
  },
  (table) => [
    oneOf("billing_events_provider", table.provider, BILLING_PROVIDER_IDS),
    index("billing_events_provider_idx").on(table.provider, table.receivedAt),
    index("billing_events_pending_idx")
      .on(table.status, table.receivedAt)
      .where(sql`${table.status} in ('received', 'failed')`),
    index("billing_events_object_id_idx")
      .on(table.objectId)
      .where(sql`${table.objectId} is not null`),
    index("billing_events_original_transaction_idx")
      .on(table.provider, table.originalTransactionId, table.providerCreatedAt)
      .where(sql`${table.originalTransactionId} is not null`),
    index("billing_events_refunded_payment_idx")
      .on(table.refundedPaymentKey)
      .where(sql`${table.refundedPaymentKey} is not null`),
  ],
);

/**
 * Optional mapping from the app's own account id (StoreKit 2 appAccountToken UUID, Google Play
 * obfuscatedExternalAccountId, RevenueCat app user id, or the site's user id for `web`) to a
 * tracked BetterRewards click.
 */
export const mobileAttributionTokens = pgTable(
  "mobile_attribution_tokens",
  {
    platform: text("platform", { enum: ["ios", "android", "web"] }).notNull(),
    externalAccountId: text("external_account_id").notNull(),
    clickId: text("click_id")
      .notNull()
      .references(() => clicks.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.platform, table.externalAccountId] }),
    index("mobile_attribution_tokens_click_idx").on(table.clickId),
    // Purchases look an account up on either platform, ignoring case.
    index("mobile_attribution_tokens_account_idx").on(sql`lower(${table.externalAccountId})`),
  ],
);
