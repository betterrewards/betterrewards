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
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { partners } from "./partners";
import { programs } from "./programs";

// Optional connection to betterrewards.network. Configured either via one-click OAuth2
// (private key encrypted at rest with AUTH_SECRET) or via NETWORK_PRIVATE_KEY env var.

/** Exactly one row (id = 1) once the instance registered with a network. */
export const networkConnection = pgTable(
  "network_connection",
  {
    id: integer("id").primaryKey().default(1),
    networkUrl: text("network_url").notNull(),
    instanceId: text("instance_id").notNull(),
    /** The network company and product this instance is bound to. */
    companyId: text("company_id"),
    productId: text("product_id"),
    productSlug: text("product_slug"),
    /** Company account that owns the product on the network. */
    companyName: text("company_name"),
    /** Public key registered with the network (to notice a changed NETWORK_PRIVATE_KEY). */
    publicKey: text("public_key").notNull(),
    /** AES-256-GCM encrypted PKCS#8 Ed25519 private key (OAuth2 flow; null when env-managed). */
    privateKeyEncrypted: text("private_key_encrypted"),
    /** AES-256-GCM encrypted HMAC match key from the network (for zero-PII emailHash matching). */
    matchKeyEncrypted: text("match_key_encrypted"),
    status: text("status", { enum: ["connected", "disconnected"] }).notNull(),
    /** Last application sequence pulled from the network. */
    applicationsCursor: text("applications_cursor").notNull().default("0"),
    /** Last partner-claim sequence pulled from the network. */
    claimsCursor: text("claims_cursor").notNull().default("0"),
    /** Hash of the product profile last published, to skip unchanged uploads. */
    productHash: text("product_hash"),
    /** Hash of the instance capabilities last published, to skip unchanged uploads. */
    capabilitiesHash: text("capabilities_hash"),
    /** Hash of the listings last published, to skip unchanged uploads. */
    listingsHash: text("listings_hash"),
    /** Hash of the desensitized partner index last published, to skip unchanged uploads. */
    partnersIndexHash: text("partners_index_hash"),
    /** Allow existing partners to discover & claim their membership on betterrewards.network. */
    syncPartnerIndex: boolean("sync_partner_index").notNull().default(true),
    /** Last UTC day (YYYY-MM-DD) reported. */
    lastReportDay: text("last_report_day"),
    lastSyncAt: timestamptz("last_sync_at"),
    lastError: text("last_error"),
    connectedAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [check("network_connection_singleton", sql`${table.id} = 1`)],
);

/** Replay protection for single-use SSO assertions and network-signed REST queries. */
export const networkNonces = pgTable(
  "network_nonces",
  {
    scope: text("scope", { enum: ["sso", "query"] }).notNull(),
    nonce: text("nonce").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.nonce] }),
    index("network_nonces_created_idx").on(table.createdAt),
  ],
);

export const networkApplicationStatus = pgEnum("network_application_status", [
  "pending",
  "approved",
  "rejected",
]);

/**
 * Applications pulled from the network. They carry no email: a partner row is created only
 * after the owner approved and the partner agreed (on the network) to share email and name.
 */
export const networkApplications = pgTable(
  "network_applications",
  {
    /** The network's application id. */
    id: text("id").primaryKey(),
    programId: text("program_id")
      .notNull()
      .references(() => programs.id),
    /** The partner's network profile id. */
    profileId: text("profile_id").notNull(),
    displayName: text("display_name").notNull(),
    verified: boolean("verified").notNull(),
    /** The network's reputation snapshot when the application was pulled (null if not sent). */
    reputation: jsonb("reputation").$type<{
      level: "new" | "rising" | "established" | "trusted";
      companies: number;
      referrals: number;
      activeCustomers: number;
      voidRate: number;
    }>(),
    channels: jsonb("channels").$type<{ url: string; type: string }[]>().notNull(),
    note: text("note"),
    status: networkApplicationStatus("status").notNull().default("pending"),
    decidedAt: timestamptz("decided_at"),
    decidedByUserId: text("decided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** When the decision reached the network; null = still to send. */
    decisionSentAt: timestamptz("decision_sent_at"),
    /** Set once the partner shared their details and a partner row exists. */
    partnerId: text("partner_id").references(() => partners.id, { onDelete: "set null" }),
    appliedAt: timestamptz("applied_at").notNull(),
    receivedAt: createdAt(),
  },
  (table) => [
    index("network_applications_status_idx").on(table.status),
    index("network_applications_profile_idx").on(table.profileId),
  ],
);
