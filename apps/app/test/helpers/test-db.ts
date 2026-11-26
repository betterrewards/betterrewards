import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { closeDatabase, createDatabase, type Database, runMigrations } from "~/server/db/index";

export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../src/server/db/migrations", import.meta.url),
);

/** Integration tests need a Postgres server; they are skipped when TEST_DATABASE_URL is unset. */
export const testDatabaseUrl = process.env.TEST_DATABASE_URL;
export const hasTestDatabase = Boolean(testDatabaseUrl);

function withDatabaseName(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

/**
 * Creates a throwaway database, migrates it (unless `migrate: false`), and returns a handle plus
 * a cleanup function.
 */
export async function createTestDatabase(options: { migrate?: boolean } = {}): Promise<{
  db: Database;
  /** Connection string of the throwaway database (e.g. for pg-boss). */
  url: string;
  drop: () => Promise<void>;
}> {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is not set");
  const name = `br_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();

  const url = withDatabaseName(testDatabaseUrl, name);
  const db = createDatabase(url, { max: 4 });
  if (options.migrate !== false) await runMigrations(db, MIGRATIONS_FOLDER);

  return {
    db,
    url,
    drop: async () => {
      await closeDatabase(db);
      const cleanup = new Client({ connectionString: testDatabaseUrl });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await cleanup.end();
    },
  };
}
