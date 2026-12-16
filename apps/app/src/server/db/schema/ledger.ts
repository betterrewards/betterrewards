import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, timestamptz } from "./columns";
import { partners } from "./partners";
import { programs } from "./programs";
import { referrals } from "./tracking";

export const entryKind = pgEnum("entry_kind", ["earning", "reversal"]);
export const entryState = pgEnum("entry_state", ["pending", "approved", "paid", "void"]);

/**
 * Append-only commission ledger (see packages/core ledger). A trigger in the migrations makes
 * every column except state and its timestamps immutable, allows only forward state changes,
 * forbids deletes, and records each transition in commission_entry_events.
 */
export const commissionEntries = pgTable(
  "commission_entries",
  {
    id: text("id").primaryKey(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    referralId: text("referral_id")
      .notNull()
      .references(() => referrals.id),
    /** Program whose terms priced the earning (snapshot for reporting). */
    programId: text("program_id").references(() => programs.id),
    kind: entryKind("kind").notNull(),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    state: entryState("state").notNull().default("pending"),
    availableAt: timestamptz("available_at").notNull(),
    paymentKey: text("payment_key"),
    reversesEntryId: text("reverses_entry_id"),
    /** Revenue the earning was computed from (earnings only), minor units. */
    commissionableRevenue: integer("commissionable_revenue"),
    sourceEventId: text("source_event_id"),
    approvedAt: timestamptz("approved_at"),
    paidAt: timestamptz("paid_at"),
    voidedAt: timestamptz("voided_at"),
    voidReason: text("void_reason"),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.reversesEntryId],
      foreignColumns: [table.id],
      name: "commission_entries_reverses_entry_fk",
    }),
    uniqueIndex("commission_entries_earning_payment_key_unique")
      .on(table.paymentKey)
      .where(sql`${table.kind} = 'earning'`),
    index("commission_entries_partner_state_idx").on(table.partnerId, table.state),
    index("commission_entries_referral_idx").on(table.referralId, table.createdAt),
    index("commission_entries_reverses_idx")
      .on(table.reversesEntryId)
      .where(sql`${table.reversesEntryId} is not null`),
    index("commission_entries_created_idx").on(table.createdAt),
    index("commission_entries_approved_idx")
      .on(table.createdAt)
      .where(sql`${table.state} = 'approved'`),
    index("commission_entries_pending_available_idx")
      .on(table.availableAt)
      .where(sql`${table.state} = 'pending'`),
    check(
      "commission_entries_kind_shape",
      sql`(${table.kind} = 'earning' and ${table.amount} > 0 and ${table.paymentKey} is not null and ${table.reversesEntryId} is null)
       or (${table.kind} = 'reversal' and ${table.amount} < 0 and ${table.paymentKey} is null and ${table.reversesEntryId} is not null)`,
    ),
    check("commission_entries_currency", sql`${table.currency} ~ '^[a-z]{3}$'`),
  ],
);

/**
 * What a commission's payment contained, so the owner can see what was sold. Only Stripe product
 * ids and amounts: no customer data. Written once, next to the earning.
 */
export const commissionEntryItems = pgTable(
  "commission_entry_items",
  {
    entryId: text("entry_id")
      .notNull()
      .references(() => commissionEntries.id),
    position: integer("position").notNull(),
    productId: text("product_id"),
    /** Line total net of tax, minor units. */
    amount: integer("amount").notNull(),
    /** Whether this line counted toward the commission. */
    eligible: boolean("eligible").notNull(),
  },
  (table) => [primaryKey({ columns: [table.entryId, table.position] })],
);

/** Every state transition of a ledger entry, written by the database trigger. */
export const commissionEntryEvents = pgTable(
  "commission_entry_events",
  {
    id: text("id")
      .primaryKey()
      .default(sql`'cee_' || replace(gen_random_uuid()::text, '-', '')`),
    entryId: text("entry_id")
      .notNull()
      .references(() => commissionEntries.id),
    fromState: entryState("from_state"),
    toState: entryState("to_state").notNull(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (table) => [index("commission_entry_events_entry_idx").on(table.entryId, table.createdAt)],
);
