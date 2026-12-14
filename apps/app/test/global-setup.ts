import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

/**
 * Makes `pnpm test` hermetic: when TEST_DATABASE_URL is not set (CI provides a service
 * container), start a throwaway Postgres with Testcontainers and hand its URL to the test
 * workers through Vitest's provide/inject. Each run gets its own container on a random port
 * (parallel runs on one machine never share it), and Testcontainers' reaper removes it even
 * if the run is killed. Without Docker the run fails loudly instead of skipping every
 * database-backed test.
 */
let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject): Promise<void> {
  if (process.env.TEST_DATABASE_URL) {
    project.provide("testDatabaseUrl", process.env.TEST_DATABASE_URL);
    return;
  }
  try {
    container = await new PostgreSqlContainer("postgres:17-alpine")
      .withDatabase("betterrewards_test")
      .withUsername("betterrewards")
      .withPassword("betterrewards")
      // Test workers clone databases in parallel; the default 100 connections run out while
      // the template database is being created.
      .withCommand(["postgres", "-c", "max_connections=300", "-c", "fsync=off"])
      .start();
  } catch (error) {
    throw new Error(
      `No TEST_DATABASE_URL set and Testcontainers could not start Postgres (${error instanceof Error ? error.message : String(error)}). ` +
        "Start Docker, or set TEST_DATABASE_URL to a disposable Postgres database.",
      { cause: error },
    );
  }
  project.provide("testDatabaseUrl", container.getConnectionUri());
}

export async function teardown(): Promise<void> {
  await container?.stop();
}

declare module "vitest" {
  interface ProvidedContext {
    testDatabaseUrl: string;
  }
}
