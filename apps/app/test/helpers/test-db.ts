import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { inject } from "vitest";
import {
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseTarget,
  grantAppRole,
  runMigrations,
} from "~/server/db/index";
import { DEFAULT_TENANT } from "~/server/tenant-id";

export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../src/server/db/migrations", import.meta.url),
);

/**
 * The Postgres server integration tests create their databases on: TEST_DATABASE_URL in CI
 * (a service container), otherwise the one test/global-setup.ts started and provided. A
 * missing URL is a loud failure, never a skip.
 */
function testDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL ?? inject("testDatabaseUrl");
}

function providedTemplateName(): string | null {
  try {
    return inject("testTemplateDb") ?? null;
  } catch {
    return null;
  }
}

const TEMPLATE_LOCK_KEY = 884_210_917;

// Tests run as a tenant of a shared database: the app's role, held to one tenant by row-level
// security. That is the stricter of the two ways to run (an instance of its own connects as the
// owner, who sees everything), so a query that works here works there.
export const TEST_TENANT = "acme";
export const TEST_APP_ROLE = "br_test_app";
const APP_PASSWORD = "br_test_app";

/** Server-wide, so made once, under the template's lock. */
async function ensureAppRole(client: { query(text: string): Promise<unknown> }): Promise<void> {
  await client.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${TEST_APP_ROLE}') THEN
      CREATE ROLE ${TEST_APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}';
    END IF;
  END $$`);
}

/** `url`'s database as one of its tenants, connected as the app's role. */
export function tenantTarget(url: string, tenantId: string): DatabaseTarget {
  const parsed = new URL(url);
  parsed.username = TEST_APP_ROLE;
  parsed.password = APP_PASSWORD;
  return { DATABASE_URL: parsed.toString(), TENANT_ID: tenantId };
}
let cachedTemplateName: string | null = null;
let templateReadyPromise: Promise<string> | null = null;

// Reuse one idle-exiting admin pool per worker (keyed by adminUrl) so create/drop cycles do not
// pay a fresh TCP + Postgres auth handshake on every file.
const adminPools = new Map<string, Pool>();

function adminPool(adminUrl: string): Pool {
  let pool = adminPools.get(adminUrl);
  if (!pool) {
    pool = new Pool({ connectionString: adminUrl, max: 2, allowExitOnIdle: true });
    pool.on("error", () => {
      // Idle connections drop when a throwaway container stops; ignore until next query.
    });
    adminPools.set(adminUrl, pool);
  }
  return pool;
}

/** Closes any cached admin pools (called before stopping the Testcontainers Postgres). */
export async function closeAdminPools(): Promise<void> {
  const pools = [...adminPools.values()];
  adminPools.clear();
  await Promise.all(pools.map((pool) => pool.end()));
}

/**
 * Drops any worker-pooled throwaway databases left on an externally provided Postgres
 * (`TEST_DATABASE_URL`) at the end of a Vitest run. Testcontainers runs skip this because
 * stopping the container destroys everything at once.
 */
export async function dropPooledTestDatabases(adminUrl: string, runPrefix: string): Promise<void> {
  const pool = adminPool(adminUrl);
  const { rows } = await pool.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE datname LIKE $1",
    [`${runPrefix}%`],
  );
  for (const { datname } of rows) {
    try {
      await pool.query(`DROP DATABASE IF EXISTS "${datname}"`);
    } catch (error) {
      if ((error as { code?: string }).code === "55006") {
        await pool.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      }
    }
  }
}

function migrationDigest(): string {
  const hash = createHash("sha256");
  const files = readdirSync(MIGRATIONS_FOLDER)
    .filter((name) => name.endsWith(".sql"))
    .toSorted();
  for (const file of files) {
    hash.update(file);
    hash.update(readFileSync(join(MIGRATIONS_FOLDER, file)));
  }
  return hash.digest("hex").slice(0, 12);
}

function withDatabaseName(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

/**
 * Ensures the per-migration-hash template database exists on `adminUrl` and returns its name.
 * Called once in `test/global-setup.ts` before workers start so workers skip hashing and locking.
 */
export async function ensureTemplateDatabase(adminUrl: string): Promise<string> {
  if (cachedTemplateName) return cachedTemplateName;
  if (templateReadyPromise) return templateReadyPromise;

  templateReadyPromise = (async () => {
    const templateName = `br_test_tpl_${migrationDigest()}`;
    const client = await adminPool(adminUrl).connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [TEMPLATE_LOCK_KEY]);
      try {
        const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [
          templateName,
        ]);
        await ensureAppRole(client);
        if (existing.rowCount === 0) {
          await client.query(`CREATE DATABASE "${templateName}"`);
          const tplDb = createDatabase(withDatabaseName(adminUrl, templateName), { max: 2 });
          try {
            await runMigrations(tplDb, MIGRATIONS_FOLDER);
            await grantAppRole(tplDb, TEST_APP_ROLE);
            await tplDb.execute(sql`select create_tenant(${TEST_TENANT})`);
          } finally {
            await closeDatabase(tplDb);
          }
        }
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [TEMPLATE_LOCK_KEY]);
      }
    } finally {
      client.release();
    }
    cachedTemplateName = templateName;
    return templateName;
  })();

  try {
    return await templateReadyPromise;
  } catch (error) {
    templateReadyPromise = null;
    throw error;
  }
}

async function cloneFromTemplate(pool: Pool, name: string, templateName: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await pool.query(`CREATE DATABASE "${name}" TEMPLATE "${templateName}"`);
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      // 55006 = object_in_use (e.g. brief autovacuum on template); retry shortly.
      if (code === "55006" && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

function providedRunPrefix(): string | null {
  try {
    return inject("testRunPrefix") ?? null;
  } catch {
    return null;
  }
}

// The owner's connection behind each tenant's `db`, naming the same tenant.
const owners = new WeakMap<Database, Database>();

/**
 * The connection for what the app itself may not do to `db`: truncate, or switch triggers off to
 * set up rows a test needs. New rows still go to the same tenant.
 */
export const ownerOf = (db: Database): Database => owners.get(db) ?? db;

type PooledDb = { url: string; db: Database; target: DatabaseTarget };

// Inside Vitest workers, standard migrated databases are reused across files via fast TRUNCATE
// reset instead of paying CREATE DATABASE + DROP DATABASE WAL overhead 30+ times per run.
// Each worker still owns its own database(s) exclusively, so parallel workers never collide.
const idleWorkerDbs = new Map<string, PooledDb[]>();

/**
 * Creates a throwaway database, migrates it (unless `migrate: false`), and returns a handle plus
 * a cleanup function. Standard migrated databases inside Vitest are pooled per worker and reset
 * via `resetTestDatabase` between files, and `db` is a tenant's connection. Pass `isolated: true`
 * for tests that install extra schemas (e.g. `pg-boss`) or alter DDL: they get a database of
 * their own, as its owner.
 */
export async function createTestDatabase(
  options: { migrate?: boolean; isolated?: boolean } = {},
): Promise<{
  db: Database;
  /** What `db` is connected to. */
  target: DatabaseTarget;
  /** The owner's connection string (e.g. for pg-boss). */
  url: string;
  drop: () => Promise<void>;
}> {
  const adminUrl = testDatabaseUrl();
  const runPrefix = providedRunPrefix();
  const canPool =
    process.env.VITEST === "true" &&
    runPrefix !== null &&
    options.migrate !== false &&
    options.isolated !== true;

  if (canPool) {
    const parked = idleWorkerDbs.get(adminUrl)?.pop();
    if (parked) {
      await resetTestDatabase(parked.db);
      return {
        ...parked,
        drop: async () => {
          const stack = idleWorkerDbs.get(adminUrl) ?? [];
          stack.push(parked);
          idleWorkerDbs.set(adminUrl, stack);
        },
      };
    }
  }

  const pool = adminPool(adminUrl);
  const prefix = canPool ? runPrefix : "br_test_";
  const name = `${prefix}${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

  if (options.migrate === false) {
    await pool.query(`CREATE DATABASE "${name}"`);
  } else {
    const templateName = providedTemplateName() ?? (await ensureTemplateDatabase(adminUrl));
    await cloneFromTemplate(pool, name, templateName);
  }

  const url = withDatabaseName(adminUrl, name);
  const own: DatabaseTarget = {
    DATABASE_URL: url,
    TENANT_ID: canPool ? TEST_TENANT : DEFAULT_TENANT,
  };
  const owner = createDatabase(own, { max: 4, allowExitOnIdle: canPool });

  if (canPool) {
    const target = tenantTarget(url, TEST_TENANT);
    const db = createDatabase(target, { max: 4, allowExitOnIdle: true });
    for (const { $client } of [owner, db]) {
      $client.on("error", () => {
        // Idle pooled connections may drop when the throwaway Postgres stops after the run.
      });
    }
    owners.set(db, owner);
    const entry: PooledDb = { url, db, target };
    return {
      ...entry,
      drop: async () => {
        const stack = idleWorkerDbs.get(adminUrl) ?? [];
        stack.push(entry);
        idleWorkerDbs.set(adminUrl, stack);
      },
    };
  }

  return {
    db: owner,
    target: own,
    url,
    drop: async () => {
      await closeDatabase(owner);
      try {
        await pool.query(`DROP DATABASE IF EXISTS "${name}"`);
      } catch (error) {
        if ((error as { code?: string }).code === "55006") {
          await pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        } else {
          throw error;
        }
      }
    },
  };
}

let cachedPublicTables: readonly string[] | null = null;

/**
 * Resets a throwaway test database back to its post-migration empty state (all public tables
 * truncated + the test tenant made again) in one fast transaction, avoiding the cost of creating
 * and dropping a Postgres database per test.
 */
export async function resetTestDatabase(db: Database): Promise<void> {
  if (!cachedPublicTables) {
    const tables = await db.execute<{ name: string }>(
      sql`select tablename as name from pg_tables where schemaname = 'public'`,
    );
    cachedPublicTables = tables.rows.map((row) => row.name);
  }
  const names = cachedPublicTables;
  await ownerOf(db).transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`truncate table ${sql.join(
        names.map((name) => sql.identifier(name)),
        sql`, `,
      )} restart identity cascade`,
    );
    await tx.execute(
      sql`select create_tenant(tenant) from unnest(array[${DEFAULT_TENANT}, ${TEST_TENANT}]) as tenant`,
    );
  });
}
