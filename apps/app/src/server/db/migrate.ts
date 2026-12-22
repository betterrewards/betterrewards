import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "./index";

// One migrator for every deployment: Docker's `migrate` command, the tests (files read from the
// migrations folder) and serverless setup (files bundled into the build, server/db/setup.ts).
// It writes drizzle.__drizzle_migrations rows exactly as drizzle's migrator does (the file's
// SHA-256 and the journal's `when`), so databases migrated either way read the same.
//
// What is applied is decided by identity, not by time: a migration ran when a row has its hash
// or its `when`. Drizzle's own rule ("anything newer than the newest row") skipped a migration
// whose `when` was older than one already applied: 0041 and 0042 were journaled that way, and
// databases from before them never got them.

export type Migration = { tag: string; query: string; hash: string; createdAt: number };

export type AppliedMigration = { hash: string; createdAt: number };

export const hashMigration = (query: string) => createHash("sha256").update(query).digest("hex");

/** The migrations that have not run yet, in journal order. */
export function pendingMigrations(
  migrations: readonly Migration[],
  applied: readonly AppliedMigration[],
): Migration[] {
  const hashes = new Set(applied.map((row) => row.hash));
  const times = new Set(applied.map((row) => row.createdAt));
  return migrations.filter(
    (migration) => !hashes.has(migration.hash) && !times.has(migration.createdAt),
  );
}

/** Serializes migrations across processes that start at the same time. */
const MIGRATION_LOCK = 4_271_903_118;

async function readApplied(db: Pick<Database, "execute">): Promise<AppliedMigration[] | null> {
  try {
    const { rows } = await db.execute<{ hash: string; created_at: string | null }>(
      sql`select hash, created_at from drizzle.__drizzle_migrations`,
    );
    return rows.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at ?? -1) }));
  } catch {
    // A new database: the migrations table does not exist yet.
    return null;
  }
}

/** How many migrations have yet to run. */
export async function countPendingMigrations(
  db: Database,
  migrations: readonly Migration[],
): Promise<number> {
  return pendingMigrations(migrations, (await readApplied(db)) ?? []).length;
}

/** Applies what has not run yet, in one transaction; returns how many ran. */
export async function applyMigrations(
  db: Database,
  migrations: readonly Migration[],
): Promise<number> {
  // Without a lock first: an up-to-date database (every request on serverless) costs one read.
  const known = await readApplied(db);
  if (known && pendingMigrations(migrations, known).length === 0) return 0;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${MIGRATION_LOCK})`);
    await tx.execute(sql`create schema if not exists drizzle`);
    await tx.execute(
      sql`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`,
    );
    const pending = pendingMigrations(migrations, (await readApplied(tx)) ?? []);
    for (const migration of pending) {
      // The whole file in one round trip (its statement breakpoints are SQL comments): the
      // database may be far away, and a new one needs every migration.
      await tx.execute(sql.raw(migration.query));
      await tx.execute(
        sql`insert into drizzle.__drizzle_migrations (hash, created_at) values (${migration.hash}, ${migration.createdAt})`,
      );
    }
    return pending.length;
  });
}
