import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  unique,
  foreignKey,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, minorUnits, timestamptz, updatedAt } from "./columns";
import { oneOf, PAYOUT_CHANNELS, PAYOUT_PROVIDER_IDS } from "./providers";
import { commissionEntries } from "./ledger";
import { partners } from "./partners";
import { tenantId, tenantPolicy, tenantReference, tenantScoped } from "./tenants";

export const payoutBatchStatus = pgEnum("payout_batch_status", ["open", "completed"]);
export const payoutStatus = pgEnum("payout_status", ["pending", "submitted", "paid", "failed"]);

/** One run of the payout job (or a manual "create batch"). */
export const payoutBatches = pgTable(
  "payout_batches",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    status: payoutBatchStatus("status").notNull().default("open"),
    createdAt: createdAt(),
    completedAt: timestamptz("completed_at"),
  },
  (table) => [
    tenantPolicy(table),
    unique("payout_batches_tenant_id_unique").on(table.tenantId, table.id),
  ],
);

export const payouts = pgTable(
  "payouts",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    batchId: text("batch_id").notNull(),
    partnerId: text("partner_id").notNull(),
    currency: text("currency").notNull(),
    amount: minorUnits("amount").notNull(),
    status: payoutStatus("status").notNull().default("pending"),
    /** Execution channel: manual, paypal, or wise. */
    provider: text("provider", { enum: PAYOUT_CHANNELS }).notNull().default("manual"),
    /** Deterministic idempotency key sent to API providers to prevent duplicate payouts. */
    idempotencyKey: text("idempotency_key"),
    /** Provider's payout/transfer id (PayPal payout_item_id or Wise transfer id). */
    providerPayoutId: text("provider_payout_id"),
    /** Provider's batch id (PayPal payout_batch_id). */
    providerBatchId: text("provider_batch_id"),
    /** Provider's raw granular status (e.g. UNCLAIMED, outgoing_payment_sent, bounced_back). */
    providerStatus: text("provider_status"),
    submittedAt: timestamptz("submitted_at"),
    submittedByUserId: text("submitted_by_user_id"),
    lastSyncedAt: timestamptz("last_synced_at"),
    /** Bank/transfer reference entered when marking the payout paid (or returned by provider). */
    reference: text("reference"),
    error: text("error"),
    paidAt: timestamptz("paid_at"),
    paidByUserId: text("paid_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("payouts", table, table.createdAt),
    tenantReference("payouts_paid_by_user_fk", table, table.paidByUserId, users).onDelete(
      "set null",
    ),
    tenantReference("payouts_submitted_by_user_fk", table, table.submittedByUserId, users).onDelete(
      "set null",
    ),
    unique("payouts_tenant_id_unique").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.batchId],
      foreignColumns: [payoutBatches.tenantId, payoutBatches.id],
      name: "payouts_batch_fk",
    }),
    foreignKey({
      columns: [table.tenantId, table.partnerId],
      foreignColumns: [partners.tenantId, partners.id],
      name: "payouts_partner_fk",
    }),
    uniqueIndex("payouts_batch_partner_currency_unique").on(
      table.batchId,
      table.partnerId,
      table.currency,
    ),
    uniqueIndex("payouts_idempotency_key_unique")
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    uniqueIndex("payouts_provider_payout_id_unique")
      .on(table.provider, table.providerPayoutId, table.tenantId)
      .where(sql`${table.providerPayoutId} is not null`),
    index("payouts_partner_idx").on(table.partnerId, table.createdAt),
    index("payouts_submitted_idx").on(table.status, table.lastSyncedAt),
    check("payouts_amount_positive", sql`${table.amount} > 0`),
    oneOf("payouts_provider", table.provider, PAYOUT_CHANNELS),
  ],
);

/**
 * Owner-configured API payout providers (PayPal Payouts, Wise Business).
 * Secrets are encrypted at rest with AES-256-GCM (HKDF from AUTH_SECRET).
 * Environment variables take precedence when present.
 */
export const payoutProviderConfigs = pgTable(
  "payout_provider_configs",
  {
    tenantId: tenantId(),
    provider: text("provider", { enum: PAYOUT_PROVIDER_IDS }).notNull(),
    enabled: boolean("enabled").notNull().default(false),
    mode: text("mode", { enum: ["sandbox", "live"] })
      .notNull()
      .default("sandbox"),
    /** Non-secret metadata: webhookId, profileId, sourceCurrency, publicKeyPem, etc. */
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Encrypted JSON holding API credentials and Wise SCA private key. */
    secretsEncrypted: text("secrets_encrypted"),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    primaryKey({ columns: [table.tenantId, table.provider] }),
    oneOf("payout_provider_configs_provider", table.provider, PAYOUT_PROVIDER_IDS),
  ],
);

/** Deduplication and audit log of inbound PayPal / Wise webhook events. */
export const payoutProviderEvents = pgTable(
  "payout_provider_events",
  {
    tenantId: tenantId(),
    id: text("id").notNull(),
    provider: text("provider", { enum: PAYOUT_PROVIDER_IDS }).notNull(),
    eventType: text("event_type").notNull(),
    payoutId: text("payout_id"),
    status: text("status", { enum: ["received", "processed", "ignored", "failed"] })
      .notNull()
      .default("received"),
    payload: jsonb("payload").notNull(),
    error: text("error"),
    receivedAt: createdAt(),
    processedAt: timestamptz("processed_at"),
  },
  (table) => [
    ...tenantScoped("payout_provider_events", table, table.receivedAt),
    tenantReference("payout_provider_events_payout_fk", table, table.payoutId, payouts).onDelete(
      "set null",
    ),
    primaryKey({ columns: [table.id, table.tenantId] }),
    oneOf("payout_provider_events_provider", table.provider, PAYOUT_PROVIDER_IDS),
    index("payout_provider_events_provider_idx").on(table.provider, table.receivedAt),
  ],
);

/** Ledger entries settled by a payout. An entry belongs to at most one live payout. */
export const payoutItems = pgTable(
  "payout_items",
  {
    tenantId: tenantId(),
    payoutId: text("payout_id").notNull(),
    entryId: text("entry_id").notNull(),
  },
  (table) => [
    ...tenantScoped("payout_items", table),
    foreignKey({
      columns: [table.tenantId, table.payoutId],
      foreignColumns: [payouts.tenantId, payouts.id],
      name: "payout_items_payout_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.entryId],
      foreignColumns: [commissionEntries.tenantId, commissionEntries.id],
      name: "payout_items_entry_fk",
    }),
    primaryKey({ columns: [table.payoutId, table.entryId] }),
    uniqueIndex("payout_items_entry_unique").on(table.entryId),
  ],
);

/** Where an outbound notification goes: a signed webhook, or a chat channel by webhook URL. */
export const WEBHOOK_ENDPOINT_KINDS = ["webhook", "slack", "discord"] as const;
export type WebhookEndpointKind = (typeof WEBHOOK_ENDPOINT_KINDS)[number];

/**
 * Outbound webhook endpoints. The signing secret is not stored: it is derived from AUTH_SECRET
 * and the endpoint id (HMAC), so no secret material lives in the database. A chat URL is itself
 * a credential, so for `slack`/`discord` it is sealed in `urlEncrypted` and `url` only holds a
 * masked form of it.
 */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    kind: text("kind", { enum: WEBHOOK_ENDPOINT_KINDS }).notNull().default("webhook"),
    url: text("url").notNull(),
    urlEncrypted: text("url_encrypted"),
    description: text("description"),
    eventTypes: text("event_types")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    unique("webhook_endpoints_tenant_id_unique").on(table.tenantId, table.id),
    oneOf("webhook_endpoints_kind", table.kind, WEBHOOK_ENDPOINT_KINDS),
    check(
      "webhook_endpoints_kind_url",
      sql`(${table.kind} = 'webhook') = (${table.urlEncrypted} is null)`,
    ),
  ],
);

export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", [
  "pending",
  "succeeded",
  "failed",
]);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id").notNull(),
    /** Event id (`evt_...`), also sent as the Idempotency-Key header. */
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    status: webhookDeliveryStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at").notNull().defaultNow(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    deliveredAt: timestamptz("delivered_at"),
    createdAt: createdAt(),
  },
  (table) => [
    ...tenantScoped("webhook_deliveries", table, table.createdAt),
    tenantReference(
      "webhook_deliveries_endpoint_fk",
      table,
      table.endpointId,
      webhookEndpoints,
    ).onDelete("cascade"),
    uniqueIndex("webhook_deliveries_endpoint_event_unique").on(table.endpointId, table.eventId),
    index("webhook_deliveries_created_idx").on(table.createdAt),
    index("webhook_deliveries_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
  ],
);
