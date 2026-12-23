import { PgBoss } from "pg-boss";
import { LruMap } from "../lru";
import { sql } from "drizzle-orm";
import { ensureQueues, PG_BOSS_SCHEMA, withBoss } from "../queue";
import {
  type Database,
  databaseIdentity,
  databaseKey,
  type DatabaseTarget,
  isShared,
  normalizeConnectionString,
} from "./index";
import {
  applyMigrations as applyPendingMigrations,
  countPendingMigrations,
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
// What is true of a shared database for all its tenants, found out once rather than for each.
const sharedChecked = new LruMap<string, true>(READY_LIMIT);

/**
 * A shared database belongs to its host, who migrates it before deploying: the app only checks
 * that it may serve tenants from it. Refuses a role the row-level security policies do not hold
 * (the owner, a superuser), which would see every tenant.
 */
async function checkSharedDatabase(db: Database, target: DatabaseTarget): Promise<void> {
  const key = databaseKey(target);
  if (sharedChecked.get(key)) return;
  const pending = await countPendingMigrations(db, MIGRATIONS);
  if (pending > 0) {
    throw new Error(
      `The shared database lacks ${pending} migrations: run \`migrate\` as its owner`,
    );
  }
  const { rows } = await db.execute<{ secured: boolean }>(
    sql`select row_security_active('public.settings') as secured`,
  );
  if (!rows[0]?.secured) {
    throw new Error(
      "TENANT_ID is set, but this database role bypasses row-level security: connect as the role given to grant_app_role()",
    );
  }
  sharedChecked.set(key, true);
}

async function checkTenant(db: Database, tenantId: string): Promise<void> {
  const { rows } = await db.execute(sql`select 1 from tenants where id = ${tenantId}`);
  if (rows.length === 0) throw new Error(`The shared database has no tenant "${tenantId}"`);
}

/**
 * Makes sure the database is migrated and the queues exist before the first request uses it. A
 * shared database is only checked; the tenant's queues are made in it.
 */
export async function ensureDatabaseReady(db: Database, target: DatabaseTarget): Promise<void> {
  const key = databaseIdentity(target);
  if (ready.get(key)) return;
  if (isShared(target)) {
    await checkSharedDatabase(db, target);
    await checkTenant(db, target.TENANT_ID);
    await withBoss(target, ensureQueues);
  } else {
    const applied = await applyMigrations(db);
    await installQueues(target.DATABASE_URL);
    if (applied > 0) console.info(`[setup] applied ${applied} database migrations`);
  }
  ready.set(key, true);
}

/** Tests only. */
export function resetDatabaseReady(): void {
  ready.clear();
  sharedChecked.clear();
}
