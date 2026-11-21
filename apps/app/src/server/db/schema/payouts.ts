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
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { commissionEntries } from "./ledger";
import { partners } from "./partners";

export const payoutBatchStatus = pgEnum("payout_batch_status", ["open", "completed"]);
export const payoutStatus = pgEnum("payout_status", ["pending", "submitted", "paid", "failed"]);

/** One run of the payout job (or a manual "create batch"). */
export const payoutBatches = pgTable("payout_batches", {
  id: text("id").primaryKey(),
  status: payoutBatchStatus("status").notNull().default("open"),
  /** Payout adapter that executes the batch: "manual" (CSV) or "webhook". */
  adapter: text("adapter").notNull(),
  createdAt: createdAt(),
  completedAt: timestamptz("completed_at"),
});

export const payouts = pgTable(
  "payouts",
  {
    id: text("id").primaryKey(),
    batchId: text("batch_id")
      .notNull()
      .references(() => payoutBatches.id),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    currency: text("currency").notNull(),
    amount: integer("amount").notNull(),
    status: payoutStatus("status").notNull().default("pending"),
    /** Bank/transfer reference entered when marking paid, or the adapter's reference. */
    reference: text("reference"),
    error: text("error"),
    paidAt: timestamptz("paid_at"),
    paidByUserId: text("paid_by_user_id").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("payouts_batch_partner_currency_unique").on(
      table.batchId,
      table.partnerId,
      table.currency,
    ),
    index("payouts_partner_idx").on(table.partnerId, table.createdAt),
    check("payouts_amount_positive", sql`${table.amount} > 0`),
  ],
);

/** Ledger entries settled by a payout. An entry belongs to at most one live payout. */
export const payoutItems = pgTable(
  "payout_items",
  {
    payoutId: text("payout_id")
      .notNull()
      .references(() => payouts.id, { onDelete: "cascade" }),
    entryId: text("entry_id")
      .notNull()
      .references(() => commissionEntries.id),
  },
  (table) => [
    primaryKey({ columns: [table.payoutId, table.entryId] }),
    uniqueIndex("payout_items_entry_unique").on(table.entryId),
  ],
);

/**
 * Outbound webhook endpoints. The signing secret is not stored: it is derived from AUTH_SECRET
 * and the endpoint id (HMAC), so no secret material lives in the database.
 */
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  description: text("description"),
  eventTypes: text("event_types")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", [
  "pending",
  "succeeded",
  "failed",
]);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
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
    uniqueIndex("webhook_deliveries_endpoint_event_unique").on(table.endpointId, table.eventId),
    index("webhook_deliveries_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
  ],
);
