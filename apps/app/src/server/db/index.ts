import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema/index";

export { schema };

export type Database = NodePgDatabase<typeof schema> & { $client: Pool };
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Either the pool-backed database or an open transaction. */
export type Executor = Database | Transaction;

/**
 * Hosted Postgres (Neon, Supabase) hands out URLs with sslmode=require, which node-postgres
 * already treats as verify-full and warns about on every connection. Spelling it verify-full
 * keeps the same check without the warning.
 */
export function normalizeConnectionString(connectionString: string): string {
  if (!/[?&]sslmode=(prefer|require|verify-ca)(&|$)/.test(connectionString))
    return connectionString;
  if (/[?&]uselibpqcompat=true(&|$)/.test(connectionString)) return connectionString;
  return connectionString.replace(
    /([?&]sslmode=)(prefer|require|verify-ca)(?=&|$)/,
    "$1verify-full",
  );
}

/** One pool per process. Plain Postgres over node-postgres (the driver pg-boss uses too). */
export function createDatabase(
  connectionString: string,
  options: { max?: number; allowExitOnIdle?: boolean } = {},
): Database {
  const pool = new Pool({
    connectionString: normalizeConnectionString(connectionString),
    max: options.max ?? 10,
    allowExitOnIdle: options.allowExitOnIdle,
  });
  return drizzle({ client: pool, schema });
}

export async function closeDatabase(db: Database): Promise<void> {
  await db.$client.end();
}

/** Applies pending migrations from `migrationsFolder` (the SQL files and meta/_journal.json). */
export async function runMigrations(db: Database, migrationsFolder: string): Promise<void> {
  await migrate(db, { migrationsFolder });
}
