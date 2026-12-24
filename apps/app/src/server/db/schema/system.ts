import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { tenantId, tenantPolicy, tenantReference, tenantScoped } from "./tenants";

/** Who did what: owner/admin actions and notable system decisions. */
export const auditEvents = pgTable(
  "audit_events",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    actorUserId: text("actor_user_id"),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    data: jsonb("data"),
    createdAt: createdAt(),
  },
  (table) => [
    ...tenantScoped("audit_events", table, table.createdAt),
    tenantReference("audit_events_actor_user_fk", table, table.actorUserId, users).onDelete(
      "set null",
    ),
    index("audit_events_created_idx").on(table.createdAt),
    index("audit_events_subject_idx").on(table.subjectType, table.subjectId),
  ],
);

/**
 * Fixed-window counters for public endpoints (click, redirect, webhook). Created UNLOGGED in
 * the migration: losing counters on a crash is acceptable, the write cost is not.
 */
export const requestRateLimits = pgTable(
  "request_rate_limits",
  {
    tenantId: tenantId(),
    key: text("key").notNull(),
    windowStart: timestamptz("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (table) => [
    tenantPolicy(table),
    primaryKey({ columns: [table.tenantId, table.key, table.windowStart] }),
    index("request_rate_limits_window_idx").on(table.windowStart),
  ],
);

/**
 * Background job state for serverless deployments (Cloudflare, Vercel), where a cron trigger
 * calls the job tick. `last_tick_at` is when the previous tick ran, so a tick queues every
 * schedule that fell due since then, however irregular the trigger (Vercel Hobby: every 15
 * minutes with up to 15 minutes of jitter). Docker's worker does not use it.
 */
export const jobTicks = pgTable(
  "job_ticks",
  {
    tenantId: tenantId(),
    id: text("id").notNull(),
    lastTickAt: timestamptz("last_tick_at").notNull(),
  },
  (table) => [tenantPolicy(table), primaryKey({ columns: [table.tenantId, table.id] })],
);

/**
 * Reference exchange rates for display (the European Central Bank's daily rates), as units of
 * each currency per euro. Fetched only once the owner has chosen a display currency.
 */
export const exchangeRates = pgTable("exchange_rates", {
  currency: text("currency").primaryKey(),
  perEur: doublePrecision("per_eur").notNull(),
  /** The day the rate is for (YYYY-MM-DD). */
  rateDate: text("rate_date").notNull(),
  updatedAt: updatedAt(),
});
