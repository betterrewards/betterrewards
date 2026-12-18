import { PgBoss } from "pg-boss";
import { LruMap } from "../lru";
import { ensureQueues, PG_BOSS_SCHEMA } from "../queue";
import { type Database, databaseIdentity, normalizeConnectionString } from "./index";
import {
  applyMigrations as applyPendingMigrations,
  hashMigration,
  type Migration,
} from "./migrate";
import journal from "./migrations/meta/_journal.json";

// Serverless deployments (Vercel, Cloudflare) set up their own database: the first request
// after a deploy applies pending migrations and installs the job queues, so a one-click deploy
// needs no `db:migrate` from a terminal. Docker keeps its `migrate` container. Both use the same
// migrator (server/db/migrate.ts), so either can take over from the other.

// Bundled into the build: Workers have no file system to read the migrations folder from.
const files = import.meta.glob<string>("./migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The migrations in journal order, read the way the migrations folder is read. */
export const MIGRATIONS: readonly Migration[] = journal.entries.map((entry) => {
  const query = files[`./migrations/${entry.tag}.sql`];
  if (query === undefined) throw new Error(`Migration ${entry.tag}.sql is missing from the build`);
  return { tag: entry.tag, query, hash: hashMigration(query), createdAt: entry.when };
});

/** Applies pending migrations; returns how many ran. */
export function applyMigrations(db: Database): Promise<number> {
  return applyPendingMigrations(db, MIGRATIONS);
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
