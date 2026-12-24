import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { timestamptz } from "./columns";
import { partners } from "./partners";
import { users } from "./auth";
import { tenantId, tenantReference, tenantScoped } from "./tenants";

/**
 * What a risk hint's evidence holds, one shape per kind (checked with zod when read). It never
 * contains payout details: for a shared payout it lists the other account's partner ids only.
 */
export type RiskEvidence =
  | { partnerIds: string[] }
  | { domain: string; matchedDomain: string }
  | { month: string; clicks: number; parameters: string[]; landingPage: string | null }
  | { month: string; count: number };

export const RISK_FLAG_KINDS = [
  "shared_payout",
  "disposable_email",
  "paid_search",
  "self_referral",
] as const;
export type RiskFlagKind = (typeof RISK_FLAG_KINDS)[number];

export const RISK_FLAG_STATUSES = ["open", "dismissed", "confirmed", "cleared"] as const;
export type RiskFlagStatus = (typeof RISK_FLAG_STATUSES)[number];

/**
 * One hint that something about a partner may be worth a look (paid ads, a shared payout
 * destination, a one-time email domain, blocked self-referrals). Hints never block or punish:
 * staff dismiss them or confirm them by suspending the partner. `(partner_id, kind, subject)` is
 * unique, where `subject` says what counts as the same hint again: the other account's user id
 * for a shared payout, the matched domain for a one-time email, the UTC month for the other two.
 */
export const riskFlags = pgTable(
  "risk_flags",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    partnerId: text("partner_id").notNull(),
    kind: text("kind", { enum: RISK_FLAG_KINDS }).notNull(),
    subject: text("subject").notNull(),
    status: text("status", { enum: RISK_FLAG_STATUSES }).notNull().default("open"),
    evidence: jsonb("evidence").$type<RiskEvidence>().notNull(),
    firstSeenAt: timestamptz("first_seen_at").notNull(),
    lastSeenAt: timestamptz("last_seen_at").notNull(),
    resolvedAt: timestamptz("resolved_at"),
    resolvedBy: text("resolved_by"),
    /** The staff note left when a hint was dismissed. Never copied into audit records. */
    note: text("note"),
  },
  (table) => [
    ...tenantScoped("risk_flags", table),
    tenantReference("risk_flags_resolved_by_fk", table, table.resolvedBy, users).onDelete(
      "set null",
    ),
    tenantReference("risk_flags_partner_fk", table, table.partnerId, partners).onDelete("cascade"),
    uniqueIndex("risk_flags_partner_kind_subject_unique").on(
      table.partnerId,
      table.kind,
      table.subject,
    ),
    // The risk page's default view and its open count: only open rows, newest activity first.
    index("risk_flags_open_idx")
      .on(table.lastSeenAt)
      .where(sql`${table.status} = 'open'`),
    check(
      "risk_flags_kind",
      sql`${table.kind} in ('shared_payout', 'disposable_email', 'paid_search', 'self_referral')`,
    ),
    check(
      "risk_flags_status",
      sql`${table.status} in ('open', 'dismissed', 'confirmed', 'cleared')`,
    ),
    check("risk_flags_subject", sql`char_length(${table.subject}) > 0`),
    check(
      "risk_flags_note_length",
      sql`${table.note} is null or char_length(${table.note}) <= 500`,
    ),
  ],
);
