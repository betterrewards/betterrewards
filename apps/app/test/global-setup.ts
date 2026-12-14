import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";
import {
  closeAdminPools,
  dropPooledTestDatabases,
  ensureTemplateDatabase,
} from "./helpers/test-db";

/**
 * Makes `pnpm test` hermetic: when TEST_DATABASE_URL is not set (CI provides a service
 * container), start a throwaway Postgres with Testcontainers and hand its URL to the test
 * workers through Vitest's provide/inject. Each run gets its own container on a random port
 * (parallel runs on one machine never share it), and Testcontainers' reaper removes it even
 * if the run is killed. Without Docker the run fails loudly instead of skipping every
 * database-backed test.
 */
let container: StartedPostgreSqlContainer | undefined;
let externalUrl: string | undefined;
let runPrefix: string | undefined;

export async function setup(project: TestProject): Promise<void> {
  let url = process.env.TEST_DATABASE_URL;
  if (url) {
    externalUrl = url;
  } else {
    try {
      container = await new PostgreSqlContainer("postgres:17-alpine")
        .withDatabase("betterrewards_test")
        .withUsername("betterrewards")
        .withPassword("betterrewards")
        // Ephemeral test container: disable durability syncs and raise connection limit for
        // parallel workers.
        .withCommand([
          "postgres",
          "-c",
          "max_connections=300",
          "-c",
          "fsync=off",
          "-c",
          "synchronous_commit=off",
          "-c",
          "full_page_writes=off",
        ])
        .start();
    } catch (error) {
      throw new Error(
        `No TEST_DATABASE_URL set and Testcontainers could not start Postgres (${error instanceof Error ? error.message : String(error)}). ` +
          "Start Docker, or set TEST_DATABASE_URL to a disposable Postgres database.",
        { cause: error },
      );
    }
    url = container.getConnectionUri();
  }
  runPrefix = `br_p_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}_`;
  project.provide("testDatabaseUrl", url);
  // Pre-build the migrated template database once so workers skip hashing and advisory locks.
  project.provide("testTemplateDb", await ensureTemplateDatabase(url));
  project.provide("testRunPrefix", runPrefix);
}

export async function teardown(): Promise<void> {
  if (externalUrl && runPrefix) {
    await dropPooledTestDatabases(externalUrl, runPrefix);
  }
  await closeAdminPools();
  await container?.stop();
}

declare module "vitest" {
  interface ProvidedContext {
    testDatabaseUrl: string;
    testTemplateDb: string;
    testRunPrefix: string;
  }
}
