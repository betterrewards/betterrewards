import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
} from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./columns";
import { tenantId, tenantPolicy, tenantReference, tenantScoped } from "./tenants";

// better-auth tables. Field names follow better-auth's schema; `users` adds the instance role.

/** owner: runs the instance (exactly one is bootstrapped); admin: team member; partner: portal. */
export const userRole = pgEnum("user_role", ["owner", "admin", "partner"]);

export const users = pgTable(
  "users",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull().default(""),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    role: userRole("role").notNull().default("partner"),
    onboardingCompletedAt: timestamptz("onboarding_completed_at"),
    /** The language the person last used the app in ("en" | "zh"): their emails follow it. */
    locale: text("locale"),
    /** Signing in takes a code from their authenticator app too (user_second_factors). */
    secondFactorEnabled: boolean("second_factor_enabled").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    unique("users_tenant_id_unique").on(table.tenantId, table.id),
    unique("users_email_unique").on(table.email, table.tenantId),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    token: text("token").notNull().unique(),
    expiresAt: timestamptz("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /** When a code from the authenticator app was last entered on this session. */
    secondFactorAt: timestamptz("second_factor_at"),
    /** When the person last proved it is them: signing in here, or a code since. */
    confirmedAt: timestamptz("confirmed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("sessions", table),
    tenantReference("sessions_user_fk", table, table.userId, users).onDelete("cascade"),
    index("sessions_user_id_idx").on(table.userId),
  ],
);

/** Two-step verification: an account's authenticator app (services/second-factor.ts). */
export const userSecondFactors = pgTable(
  "user_second_factors",
  {
    tenantId: tenantId(),
    userId: text("user_id").primaryKey(),
    /** Encrypted with a key derived from AUTH_SECRET, and bound to the account. */
    secretEncrypted: text("secret_encrypted").notNull(),
    /** Null until a first code was entered: until then it asks nothing of anyone. */
    confirmedAt: timestamptz("confirmed_at"),
    /** The time step of the last code used; an earlier or equal one is refused. */
    lastStep: integer("last_step"),
    /** Unused recovery codes. */
    recoveryCodeHashes: text("recovery_code_hashes").array().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("user_second_factors", table),
    tenantReference("user_second_factors_user_fk", table, table.userId, users).onDelete("cascade"),
  ],
);

/** Linked sign-in methods (Google). A magic link sign-in alone creates no row. */
export const accounts = pgTable(
  "accounts",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamptz("access_token_expires_at"),
    refreshTokenExpiresAt: timestamptz("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("accounts", table),
    tenantReference("accounts_user_fk", table, table.userId, users).onDelete("cascade"),
    index("accounts_user_id_idx").on(table.userId),
  ],
);

/** Magic link tokens. `identifier` = email, `value` = token. */
export const verifications = pgTable(
  "verifications",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("verifications", table),
    index("verifications_identifier_idx").on(table.identifier),
  ],
);

/** better-auth rate limit buckets (`rateLimit.storage: "database"`). */
export const authRateLimits = pgTable(
  "auth_rate_limits",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    count: integer("count").notNull(),
    lastRequest: bigint("last_request", { mode: "number" }).notNull(),
  },
  (table) => [
    ...tenantScoped("auth_rate_limits", table),
    unique("auth_rate_limits_key_unique").on(table.key, table.tenantId),
    index("auth_rate_limits_last_request_idx").on(table.lastRequest),
  ],
);
