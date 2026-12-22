import { type SQL, sql } from "drizzle-orm";

/**
 * The advisory lock for `key`, as an argument to pg_advisory_xact_lock() and its kind. Advisory
 * locks belong to the whole database, so the key names the tenant: two tenants never wait for
 * (or, with a try lock, skip because of) each other.
 */
export const lockKey = (key: string): SQL =>
  sql`hashtextextended(concat(current_setting('app.tenant_id', true), ':', ${key}::text), 0)`;
