import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { applyMigrations, hashMigration, type Migration } from "./migrate";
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

/**
 * The database a connection string points at, without its password: the key for state kept per
 * database (migrations checked, the address remembered), so a rotated password does not look
 * like a new database.
 */
export function databaseIdentity(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    url.password = "";
    return url.toString();
  } catch {
    return connectionString;
  }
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

/**
 * Opens the pool's free connections at once and returns them idle. A request's pool opens a
 * connection only when a query needs one, so the session lookup's handshake and the handshakes of
 * the queries after it come one after another; started together they overlap. A failed connect
 * is left to the query that needs the connection to report.
 */
export function warmPool(db: Database): void {
  const pool = db.$client;
  const free = (pool.options.max ?? 10) - pool.totalCount;
  for (let i = 0; i < free; i++) {
    pool.connect().then(
      (client) => client.release(),
      () => undefined,
    );
  }
}

export async function closeDatabase(db: Database): Promise<void> {
  await db.$client.end();
}

const isJournal = (value: unknown): value is { entries: { tag: string; when: number }[] } =>
  typeof value === "object" && value !== null && "entries" in value && Array.isArray(value.entries);

/** The migrations in `migrationsFolder` (the SQL files and meta/_journal.json), in journal order. */
export function readMigrations(migrationsFolder: string): Migration[] {
  const journal: unknown = JSON.parse(
    readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  );
  if (!isJournal(journal))
    throw new Error(`${migrationsFolder} has no readable meta/_journal.json`);
  return journal.entries.map((entry) => {
    const query = readFileSync(join(migrationsFolder, `${entry.tag}.sql`), "utf8");
    return { tag: entry.tag, query, hash: hashMigration(query), createdAt: entry.when };
  });
}

/** Applies pending migrations from `migrationsFolder`; returns how many ran. */
export function runMigrations(db: Database, migrationsFolder: string): Promise<number> {
  return applyMigrations(db, readMigrations(migrationsFolder));
}
