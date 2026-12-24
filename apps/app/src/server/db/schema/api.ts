import { index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, timestamptz } from "./columns";
import { tenantId, tenantReference, tenantScoped } from "./tenants";

/**
 * Admin API tokens the owner created under Settings → API (server/api). Only a SHA-256 hash of
 * the token is stored; the token itself is shown once, when it is created.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The token's first characters, so the owner can tell tokens apart. */
    prefix: text("prefix").notNull(),
    scopes: text("scopes").array().notNull(),
    createdByUserId: text("created_by_user_id"),
    createdAt: createdAt(),
    lastUsedAt: timestamptz("last_used_at"),
    expiresAt: timestamptz("expires_at"),
    revokedAt: timestamptz("revoked_at"),
  },
  (table) => [
    ...tenantScoped("api_tokens", table),
    tenantReference("api_tokens_created_by_user_fk", table, table.createdByUserId, users).onDelete(
      "set null",
    ),
    uniqueIndex("api_tokens_hash_unique").on(table.tokenHash),
    index("api_tokens_created_idx").on(table.createdAt),
  ],
);
