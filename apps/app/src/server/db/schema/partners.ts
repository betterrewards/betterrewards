import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  unique,
} from "drizzle-orm/pg-core";
import type { AudienceSize, PartnerChannel, PartnerProofLink } from "../../../lib/onboarding";
import { users } from "./auth";
import { bytea, createdAt, minorUnits, timestamptz, updatedAt } from "./columns";
import { durationKind, programs, rateType } from "./programs";
import { tenantId, tenantPolicy, tenantReference, tenantScoped } from "./tenants";

/** One fact an application's source shows the owner, e.g. a directory's reputation level. */
export type PartnerSourceAttribute = { label: string; value: string; url?: string | null };

export const partnerStatus = pgEnum("partner_status", [
  "pending",
  "approved",
  "rejected",
  "suspended",
]);

/**
 * A named set of partners in one program, sharing one layer of commission terms between the
 * program's and each partner's own. Every terms column is nullable: empty inherits the program.
 * The name is the owner's own label; partners never see it.
 */
export const partnerGroups = pgTable(
  "partner_groups",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    programId: text("program_id").notNull(),
    name: text("name").notNull(),
    rateType: rateType("rate_type"),
    rateBps: integer("rate_bps"),
    rateAmount: minorUnits("rate_amount"),
    rateCurrency: text("rate_currency"),
    durationKind: durationKind("duration_kind"),
    durationMonths: integer("duration_months"),
    holdDays: integer("hold_days"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    tenantReference("partner_groups_program_fk", table, table.programId, programs),
    // The composite key a partner's (group_id, program_id) foreign key points at.
    unique("partner_groups_tenant_id_program_unique").on(table.tenantId, table.id, table.programId),
    uniqueIndex("partner_groups_name_program_unique").on(
      sql`lower(${table.name})`,
      table.programId,
    ),
    index("partner_groups_program_idx").on(table.programId),
    check(
      "partner_groups_rate_shape",
      sql`(${table.rateType} is null and ${table.rateBps} is null and ${table.rateAmount} is null and ${table.rateCurrency} is null)
       or (${table.rateType} = 'percent' and ${table.rateBps} between 0 and 10000 and ${table.rateAmount} is null and ${table.rateCurrency} is null)
       or (${table.rateType} = 'flat' and ${table.rateBps} is null and ${table.rateAmount} > 0 and ${table.rateCurrency} ~ '^[a-z]{3}$')`,
    ),
    check(
      "partner_groups_duration_shape",
      sql`(${table.durationKind} is not distinct from 'fixed_months') = (${table.durationMonths} is not null)
       and (${table.durationMonths} is null or ${table.durationMonths} between 1 and 120)`,
    ),
    check(
      "partner_groups_hold_days",
      sql`${table.holdDays} is null or ${table.holdDays} between 0 and 365`,
    ),
  ],
);

/**
 * A person's membership in one program. One account (user_id, email) can hold several, one per
 * program; attribution, codes, overrides, the ledger and payouts all hang off this row.
 */
export const partners = pgTable(
  "partners",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    /** Stands for the partner in their click ids (tracking/click-ids.ts), where the id is too long. */
    number: integer("number").generatedAlwaysAsIdentity(),
    /** Portal login. Null for partners the owner created without an account yet. */
    userId: text("user_id"),
    programId: text("program_id").notNull(),
    status: partnerStatus("status").notNull().default("pending"),
    /** The partner's group in this program, if any. The composite key below keeps it in-program. */
    groupId: text("group_id"),
    name: text("name").notNull(),
    email: text("email").notNull(),
    /** The owner's own id for this partner; keys the `payout.confirmed` webhook. */
    externalId: text("external_id"),
    /**
     * Where the application came from when it arrived through the Admin API (e.g. a partner
     * directory or the owner's own form); null for the join page and partners the owner added.
     */
    source: text("source"),
    /** The source's own id for this application; with `source`, makes the API idempotent. */
    sourceRef: text("source_ref"),
    /** What the source tells the owner about the applicant: label, value and optional link. */
    sourceAttributes: jsonb("source_attributes").$type<PartnerSourceAttribute[]>(),
    /** Optional note from the partner's application (e.g. where they promote). */
    /** The language they applied in; emails use it until they have an account of their own. */
    locale: text("locale", { enum: ["en", "zh"] }),
    applicationNote: text("application_note"),
    /** The code the partner asked for when applying; reserved until they are rejected. */
    requestedCode: text("requested_code"),
    /** Why the application was rejected; shown to the partner. */
    statusReason: text("status_reason"),
    termsAcceptedAt: timestamptz("terms_accepted_at"),
    /** Hash of the partner agreement they accepted. */
    termsVersion: text("terms_version"),
    /** Set when the partner left the program themselves; the owner cannot reinstate them. */
    leftAt: timestamptz("left_at"),
    statusChangedAt: timestamptz("status_changed_at"),
    /**
     * When their first welcome email went out. The start emails (services/start-emails.ts) count
     * from here, so nobody gets one who was never welcomed, e.g. partners imported quietly.
     */
    welcomedAt: timestamptz("welcomed_at"),
    /** When the two start emails went out: each is sent once. */
    startEmailAt: timestamptz("start_email_at"),
    checkInEmailAt: timestamptz("check_in_email_at"),
    /** They asked for no more start emails; holds for every membership of this address. */
    startEmailsStoppedAt: timestamptz("start_emails_stopped_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("partners", table, table.createdAt),
    tenantReference("partners_user_fk", table, table.userId, users).onDelete("set null"),
    unique("partners_tenant_id_unique").on(table.tenantId, table.id),
    unique("partners_tenant_number_unique").on(table.tenantId, table.number),
    foreignKey({
      columns: [table.tenantId, table.programId],
      foreignColumns: [programs.tenantId, programs.id],
      name: "partners_program_fk",
    }),
    uniqueIndex("partners_email_program_unique").on(sql`lower(${table.email})`, table.programId),
    uniqueIndex("partners_user_program_unique").on(table.userId, table.programId),
    uniqueIndex("partners_external_id_program_unique").on(table.externalId, table.programId),
    uniqueIndex("partners_source_ref_program_unique").on(
      table.source,
      table.sourceRef,
      table.programId,
    ),
    index("partners_program_status_idx").on(table.programId, table.status),
    index("partners_group_idx").on(table.groupId),
    uniqueIndex("partners_requested_code_unique").on(
      sql`lower(${table.requestedCode})`,
      table.tenantId,
    ),
    // A null group_id matches nothing (MATCH SIMPLE), so ungrouped partners pass whatever
    // program they are in; a set one must name a group of this same program.
    foreignKey({
      columns: [table.tenantId, table.groupId, table.programId],
      foreignColumns: [partnerGroups.tenantId, partnerGroups.id, partnerGroups.programId],
      name: "partners_group_program_fk",
    }),
  ],
);

/**
 * How a partner wants to be paid, entered by the partner in the portal and shown to the owner
 * in the payout CSV. One row per account (shared by all the account's programs). The details
 * are encrypted at rest with a key derived from AUTH_SECRET, and bound to the account.
 */
export const payeeDetails = pgTable(
  "payee_details",
  {
    tenantId: tenantId(),
    userId: text("user_id").primaryKey(),
    method: text("method", {
      enum: ["paypal", "wise", "bank_transfer", "alipay", "other"],
    }).notNull(),
    /** AES-256-GCM: base64url(iv).base64url(ciphertext+tag). Human-readable summary or email. */
    detailsEncrypted: text("details_encrypted").notNull(),
    /** Encrypted JSON for structured bank / Alipay fields used by API payout providers (e.g. Wise). */
    structuredEncrypted: text("structured_encrypted"),
    /** Encrypted JSON: { legalName, taxId }, for the owner's records and payout statements. */
    taxEncrypted: text("tax_encrypted"),
    /**
     * When the money was last pointed at another account than before; null while it is still the
     * first one. Until a payout has gone there, sending one asks the owner to confirm it.
     */
    destinationChangedAt: timestamptz("destination_changed_at"),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("payee_details", table),
    tenantReference("payee_details_user_fk", table, table.userId, users).onDelete("cascade"),
  ],
);

/**
 * Promotion profile and supporting links submitted by a partner during onboarding,
 * shown to staff when reviewing partner applications. One row per account.
 */
export const partnerProfiles = pgTable(
  "partner_profiles",
  {
    tenantId: tenantId(),
    userId: text("user_id").primaryKey(),
    bio: text("bio").notNull().default(""),
    websiteUrl: text("website_url"),
    audienceSize: text("audience_size").$type<AudienceSize>(),
    channels: jsonb("channels")
      .$type<PartnerChannel[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    proofLinks: jsonb("proof_links")
      .$type<PartnerProofLink[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("partner_profiles", table),
    tenantReference("partner_profiles_user_fk", table, table.userId, users).onDelete("cascade"),
  ],
);

/**
 * Supporting proof files (PDF / screenshots / media kits) uploaded by partners during onboarding.
 * Stored in Postgres so standalone deployments need no external object storage; deleted on account deletion.
 */
export const partnerProofFiles = pgTable(
  "partner_proof_files",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    data: bytea("data").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    ...tenantScoped("partner_proof_files", table),
    tenantReference("partner_proof_files_user_fk", table, table.userId, users).onDelete("cascade"),
    index("partner_proof_files_user_id_idx").on(table.userId),
  ],
);

/** Per-partner commission override. A null column inherits the program's value. */
export const partnerOverrides = pgTable(
  "partner_overrides",
  {
    tenantId: tenantId(),
    partnerId: text("partner_id").primaryKey(),
    rateType: rateType("rate_type"),
    rateBps: integer("rate_bps"),
    rateAmount: minorUnits("rate_amount"),
    rateCurrency: text("rate_currency"),
    durationKind: durationKind("duration_kind"),
    durationMonths: integer("duration_months"),
    holdDays: integer("hold_days"),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("partner_overrides", table),
    tenantReference("partner_overrides_partner_fk", table, table.partnerId, partners).onDelete(
      "cascade",
    ),
    check(
      "partner_overrides_rate_shape",
      sql`(${table.rateType} is null and ${table.rateBps} is null and ${table.rateAmount} is null and ${table.rateCurrency} is null)
       or (${table.rateType} = 'percent' and ${table.rateBps} between 0 and 10000 and ${table.rateAmount} is null and ${table.rateCurrency} is null)
       or (${table.rateType} = 'flat' and ${table.rateBps} is null and ${table.rateAmount} > 0 and ${table.rateCurrency} ~ '^[a-z]{3}$')`,
    ),
    check(
      "partner_overrides_duration_shape",
      sql`(${table.durationKind} is not distinct from 'fixed_months') = (${table.durationMonths} is not null)
       and (${table.durationMonths} is null or ${table.durationMonths} between 1 and 120)`,
    ),
    check(
      "partner_overrides_hold_days",
      sql`${table.holdDays} is null or ${table.holdDays} between 0 and 365`,
    ),
  ],
);

/**
 * Referral codes: `https://<saas>/?via=<code>` and, with TRACKING_DOMAIN set,
 * `https://<tracking-domain>/<code>`. Codes are stored lowercase.
 */
export const referralCodes = pgTable(
  "referral_codes",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    partnerId: text("partner_id").notNull(),
    code: text("code").notNull(),
    disabledAt: timestamptz("disabled_at"),
    createdAt: createdAt(),
  },
  (table) => [
    ...tenantScoped("referral_codes", table),
    tenantReference("referral_codes_partner_fk", table, table.partnerId, partners).onDelete(
      "cascade",
    ),
    unique("referral_codes_code_unique").on(table.code, table.tenantId),
    index("referral_codes_partner_id_idx").on(table.partnerId),
    check("referral_codes_format", sql`${table.code} ~ '^[a-z0-9][a-z0-9_-]{1,62}$'`),
  ],
);

/**
 * Promotion codes in the web payment provider (`PromotionCodeIssuer`, Stripe today) that attribute
 * a checkout to a partner (code beats click). `externalId` and `couponId` are the provider's ids.
 */
export const promotionCodes = pgTable(
  "promotion_codes",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    partnerId: text("partner_id").notNull(),
    programId: text("program_id").notNull(),
    code: text("code").notNull(),
    externalId: text("external_id").notNull(),
    couponId: text("coupon_id").notNull(),
    /** Created by the instance (Coupons/Promotion codes: write) or mapped from an existing code. */
    origin: text("origin", { enum: ["created", "mapped"] }).notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    unique("promotion_codes_tenant_id_unique").on(table.tenantId, table.id),
    tenantReference("promotion_codes_program_fk", table, table.programId, programs),
    tenantReference("promotion_codes_partner_fk", table, table.partnerId, partners).onDelete(
      "cascade",
    ),
    unique("promotion_codes_external_id_unique").on(table.externalId, table.tenantId),
    index("promotion_codes_partner_id_idx").on(table.partnerId),
    uniqueIndex("promotion_codes_code_lower_unique").on(sql`lower(${table.code})`, table.tenantId),
  ],
);
