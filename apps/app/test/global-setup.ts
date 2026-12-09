import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Makes `pnpm test` hermetic locally: when TEST_DATABASE_URL is not set (CI provides it as
 * a service container), start a throwaway Postgres in Docker and point the suite at it, so
 * integration tests never silently skip on a developer machine. Teardown removes it.
 * Without Docker the run fails fast with instructions instead of reporting a green suite
 * that skipped every database-backed test.
 */
const CONTAINER = `br-test-pg-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

/**
 * Handoff file for the URL: workers may be spawned before global setup runs, so neither
 * process.env nor provide/inject reliably reaches every worker in time. The file is
 * written before any test executes and read lazily at database-creation time.
 */
export const TEST_DATABASE_URL_FILE = join(tmpdir(), "betterrewards-test-pg-url");
const USER = "betterrewards";
const PASSWORD = "betterrewards";
const DATABASE = "betterrewards_test";

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function setup({
  provide,
}: {
  provide: (key: string, value: string) => void;
}): Promise<void> {
  if (process.env.TEST_DATABASE_URL) {
    provide("testDatabaseUrl", process.env.TEST_DATABASE_URL);
    return;
  }
  try {
    try {
      docker(["rm", "-f", CONTAINER]);
    } catch {
      // No leftover with this name.
    }
    docker([
      "run",
      "-d",
      "--rm",
      "--name",
      CONTAINER,
      "-e",
      `POSTGRES_USER=${USER}`,
      "-e",
      `POSTGRES_PASSWORD=${PASSWORD}`,
      "-e",
      `POSTGRES_DB=${DATABASE}`,
      "-p",
      "127.0.0.1::5432",
      "postgres:17-alpine",
      // Dozens of test workers clone databases at once; the default 100-connection
      // ceiling is regularly exceeded while the template database is created.
      "-c",
      "max_connections=300",
    ]);
    const port = docker(["port", CONTAINER, "5432"]).split(":").at(-1);
    if (!port) throw new Error("docker did not report a mapped port");
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      try {
        docker(["exec", CONTAINER, "pg_isready", "-U", USER, "-d", DATABASE]);
        ready = true;
      } catch {
        await sleep(500);
      }
    }
    if (!ready) throw new Error("test Postgres did not become ready in 30s");
    process.env.TEST_DATABASE_URL = `postgres://${USER}:${PASSWORD}@localhost:${port}/${DATABASE}`;
    provide("testDatabaseUrl", process.env.TEST_DATABASE_URL);
    writeFileSync(TEST_DATABASE_URL_FILE, process.env.TEST_DATABASE_URL);
  } catch (error) {
    try {
      docker(["rm", "-f", CONTAINER]);
    } catch {
      // No container was started (docker missing or run failed before creation).
    }
    throw new Error(
      `No TEST_DATABASE_URL set and Docker could not provide a test Postgres (${error instanceof Error ? error.message : String(error)}). ` +
        "Install Docker, or set TEST_DATABASE_URL to a disposable Postgres database.",
      { cause: error },
    );
  }
}

export async function teardown(): Promise<void> {
  try {
    docker(["rm", "-f", CONTAINER]);
  } catch {
    // Already gone (setup returned early because TEST_DATABASE_URL was provided).
  }
  try {
    rmSync(TEST_DATABASE_URL_FILE, { force: true });
  } catch {
    // Best effort: a stale file is overwritten by the next run's setup.
  }
}
