import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { inject } from "vitest";
import { closeDatabase, createDatabase, type Database, runMigrations } from "~/server/db/index";

declare module "vitest" {
  interface ProvidedContext {
    testDatabaseUrl: string;
  }
}

export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../src/server/db/migrations", import.meta.url),
);

/**
 * Integration tests need a Postgres server. CI sets TEST_DATABASE_URL to its service
 * container; locally test/global-setup.ts starts a throwaway Docker Postgres and provides
 * the URL through Vitest's inject channel, so the suite never silently skips.
 *
 * Resolved lazily at database-creation time, not at import time: test-file collection can
 * run in a worker spawned before global setup finished, so an import-time read races it
 * and randomly skips suites. Missing URL is a loud failure, never a skip.
 */
let resolvedTestDatabaseUrl: string | undefined;
function resolveTestDatabaseUrlOnce(): string | undefined {
  if (resolvedTestDatabaseUrl) return resolvedTestDatabaseUrl;
  if (process.env.TEST_DATABASE_URL) {
    resolvedTestDatabaseUrl = process.env.TEST_DATABASE_URL;
    return resolvedTestDatabaseUrl;
  }
  // Workers spawned before global setup finished miss both process.env and provide();
  // the setup's handoff file is written by setup before it completes.
  try {
    const fromFile = readFileSync(join(tmpdir(), "betterrewards-test-pg-url"), "utf8").trim();
    if (fromFile) resolvedTestDatabaseUrl = fromFile;
  } catch {
    // No handoff file yet (setup still starting the container).
  }
  if (resolvedTestDatabaseUrl) return resolvedTestDatabaseUrl;
  try {
    resolvedTestDatabaseUrl = inject("testDatabaseUrl");
  } catch {
    return undefined;
  }
  return resolvedTestDatabaseUrl;
}

/**
 * Waits (briefly) for global setup to publish the URL: a worker can reach its first
 * beforeAll while setup is still starting the container, and failing that race is worse
 * than waiting for it.
 */
async function resolveTestDatabaseUrl(): Promise<string | undefined> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const url = resolveTestDatabaseUrlOnce();
    if (url) return url;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return resolveTestDatabaseUrlOnce();
}

const TEMPLATE_LOCK_KEY = 884_210_917;
let cachedTemplateName: string | null = null;
let templateReadyPromise: Promise<string> | null = null;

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

async function ensureTemplateDatabase(adminUrl: string): Promise<string> {
  if (cachedTemplateName) return cachedTemplateName;
  if (templateReadyPromise) return templateReadyPromise;

  templateReadyPromise = (async () => {
    const templateName = `br_test_tpl_${migrationDigest()}`;
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query("SELECT pg_advisory_lock($1)", [TEMPLATE_LOCK_KEY]);
      try {
        const existing = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [
          templateName,
        ]);
        if (existing.rowCount === 0) {
          await admin.query(`CREATE DATABASE "${templateName}"`);
          const tplDb = createDatabase(withDatabaseName(adminUrl, templateName), { max: 2 });
          try {
            await runMigrations(tplDb, MIGRATIONS_FOLDER);
          } finally {
            await closeDatabase(tplDb);
          }
        }
      } finally {
        await admin.query("SELECT pg_advisory_unlock($1)", [TEMPLATE_LOCK_KEY]);
      }
    } finally {
      await admin.end();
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

async function cloneFromTemplate(admin: Client, name: string, templateName: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${templateName}"`);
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

/**
 * Creates a throwaway database, migrates it (unless `migrate: false`), and returns a handle plus
 * a cleanup function. Migrated databases clone from a cached per-migration-hash template database
 * so repeated test suites avoid re-running all SQL migrations.
 */
export async function createTestDatabase(options: { migrate?: boolean } = {}): Promise<{
  db: Database;
  /** Connection string of the throwaway database (e.g. for pg-boss). */
  url: string;
  drop: () => Promise<void>;
}> {
  const testDatabaseUrl = await resolveTestDatabaseUrl();
  if (!testDatabaseUrl) {
    throw new Error(
      "No test database URL: set TEST_DATABASE_URL or run via the app Vitest project (its global setup provides one, starting Docker Postgres when needed).",
    );
  }
  const name = `br_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

  if (options.migrate === false) {
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    await admin.end();
  } else {
    const templateName = await ensureTemplateDatabase(testDatabaseUrl);
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    try {
      await cloneFromTemplate(admin, name, templateName);
    } finally {
      await admin.end();
    }
  }

  const url = withDatabaseName(testDatabaseUrl, name);
  const db = createDatabase(url, { max: 4 });

  return {
    db,
    url,
    drop: async () => {
      await closeDatabase(db);
      const cleanup = new Client({ connectionString: testDatabaseUrl });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
