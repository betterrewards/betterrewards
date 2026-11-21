import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, text } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { partners } from "./partners";
import { programs } from "./programs";

// Optional connection to a betterrewards network (NETWORK_URL + NETWORK_PRIVATE_KEY). Nothing
// here is used while those are unset. The private key never touches the database.

/** Exactly one row (id = 1) once the instance registered with a network. */
export const networkConnection = pgTable(
  "network_connection",
  {
    id: integer("id").primaryKey().default(1),
    networkUrl: text("network_url").notNull(),
    instanceId: text("instance_id").notNull(),
    /** Public key registered with the network (to notice a changed NETWORK_PRIVATE_KEY). */
    publicKey: text("public_key").notNull(),
    status: text("status", { enum: ["connected", "disconnected"] }).notNull(),
    /** Last application sequence pulled from the network. */
    applicationsCursor: text("applications_cursor").notNull().default("0"),
    /** Hash of the listings last published, to skip unchanged uploads. */
    listingsHash: text("listings_hash"),
    /** Last UTC day (YYYY-MM-DD) reported. */
    lastReportDay: text("last_report_day"),
    lastSyncAt: timestamptz("last_sync_at"),
    lastError: text("last_error"),
    connectedAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [check("network_connection_singleton", sql`${table.id} = 1`)],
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
