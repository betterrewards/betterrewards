import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { LruMap } from "../lru";
import { ensureQueues, PG_BOSS_SCHEMA } from "../queue";
import { type Database, databaseIdentity, normalizeConnectionString } from "./index";
import journal from "./migrations/meta/_journal.json";

// Serverless deployments (Vercel, Cloudflare) set up their own database: the first request
// after a deploy applies pending migrations and installs the job queues, so a one-click deploy
// needs no `db:migrate` from a terminal. Docker keeps its `migrate` container. Both write the
// same drizzle.__drizzle_migrations rows (same hash and timestamp per migration), so either can
// take over from the other.

type Migration = { tag: string; query: string; hash: string; createdAt: number };

// Bundled into the build: Workers have no file system to read the migrations folder from.
const files = import.meta.glob<string>("./migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The migrations in journal order, read the way drizzle's migrator reads them. */
export const MIGRATIONS: readonly Migration[] = journal.entries.map((entry) => {
  const query = files[`./migrations/${entry.tag}.sql`];
  if (query === undefined) throw new Error(`Migration ${entry.tag}.sql is missing from the build`);
  return {
    tag: entry.tag,
    query,
    hash: createHash("sha256").update(query).digest("hex"),
    createdAt: entry.when,
  };
});

/** Serializes setup across instances that start at the same time. */
const SETUP_LOCK = 4_271_903_118;

/** Applies pending migrations; returns how many ran. */
export async function applyMigrations(db: Database): Promise<number> {
  const latest = MIGRATIONS.at(-1)?.createdAt ?? 0;
  try {
    const { rows } = await db.execute<{ last: string | null }>(
      sql`select max(created_at) as last from drizzle.__drizzle_migrations`,
    );
    const [row] = rows;
    if (Number(row?.last ?? 0) >= latest) return 0;
  } catch {
    // A new database: the migrations table does not exist yet.
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SETUP_LOCK})`);
    await tx.execute(sql`create schema if not exists drizzle`);
    await tx.execute(
      sql`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`,
    );
    const { rows } = await tx.execute<{ last: string | null }>(
      sql`select max(created_at) as last from drizzle.__drizzle_migrations`,
    );
    const [row] = rows;
    const last = row?.last === null || row?.last === undefined ? null : Number(row.last);
    let applied = 0;
    for (const migration of MIGRATIONS) {
      if (last !== null && last >= migration.createdAt) continue;
      // The whole file in one round trip (its statement breakpoints are SQL comments): the
      // database may be far from a Worker, and a new one needs every migration.
      await tx.execute(sql.raw(migration.query));
      await tx.execute(
        sql`insert into drizzle.__drizzle_migrations (hash, created_at) values (${migration.hash}, ${migration.createdAt})`,
      );
      applied += 1;
    }
    return applied;
  });
}

/** Installs or upgrades pg-boss's schema and creates the queues. */
export async function installQueues(connectionString: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: normalizeConnectionString(connectionString),
    schema: PG_BOSS_SCHEMA,
    max: 2,
    migrate: true,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  let stopping = false;
  boss.on("error", (error) => {
    if (!stopping) console.error("[setup] queue error", error);
  });
  await boss.start();
  try {
    await ensureQueues(boss);
  } finally {
    stopping = true;
    await boss.stop({ graceful: false, close: true });
  }
}

// Once per database in this process (Vercel) or isolate (Cloudflare), keyed without the
// password and bounded, so an isolate that serves many databases does not hold them all. Only
// the outcome is shared, not the promise: on Workers, a request may not wait on I/O that
// another request started.
const READY_LIMIT = 512;
const ready = new LruMap<string, true>(READY_LIMIT);

/** Makes sure the database is migrated and the queues exist before the first request uses it. */
export async function ensureDatabaseReady(db: Database, connectionString: string): Promise<void> {
  const key = databaseIdentity(connectionString);
  if (ready.get(key)) return;
  const applied = await applyMigrations(db);
  await installQueues(connectionString);
  if (applied > 0) console.info(`[setup] applied ${applied} database migrations`);
  ready.set(key, true);
}

/** Tests only. */
export function resetDatabaseReady(): void {
  ready.clear();
}
