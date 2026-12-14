import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { inject } from "vitest";
import { closeDatabase, createDatabase, type Database, runMigrations } from "~/server/db/index";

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
  const adminUrl = testDatabaseUrl();
  const name = `br_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

  if (options.migrate === false) {
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    await admin.end();
  } else {
    const templateName = await ensureTemplateDatabase(adminUrl);
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await cloneFromTemplate(admin, name, templateName);
    } finally {
      await admin.end();
    }
  }

  const url = withDatabaseName(adminUrl, name);
  const db = createDatabase(url, { max: 4 });

  return {
    db,
    url,
    drop: async () => {
      await closeDatabase(db);
      const cleanup = new Client({ connectionString: adminUrl });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
