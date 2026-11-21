import { fileURLToPath } from "node:url";
import { closeDatabase, createDatabase, runMigrations } from "@better-rewards/app/db";
import { PgBoss } from "pg-boss";
import { parseWorkerEnv } from "./env";

// Commands (same Docker image as the app):
//   node worker/index.mjs migrate   apply database migrations, then exit
//   node worker/index.mjs           run background jobs
// The build copies the SQL migrations next to the bundle (dist/migrations).
const MIGRATIONS_FOLDER =
  process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL("./migrations", import.meta.url));

async function migrate(databaseUrl: string): Promise<void> {
  const db = createDatabase(databaseUrl, { max: 1 });
  try {
    await runMigrations(db, MIGRATIONS_FOLDER);
    console.info("[migrate] database is up to date");
  } finally {
    await closeDatabase(db);
  }
}

async function work(databaseUrl: string): Promise<void> {
  const boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss" });
  boss.on("error", (error) => console.error("[worker] queue error", error));

  await boss.start();
  console.info("[worker] started");

  const shutdown = async (signal: string) => {
    console.info(`[worker] ${signal} received, stopping`);
    await boss.stop({ graceful: true, timeout: 30_000 });
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

async function main(): Promise<void> {
  const env = parseWorkerEnv(process.env);
  if (process.argv[2] === "migrate") {
    await migrate(env.DATABASE_URL);
    return;
  }
  await work(env.DATABASE_URL);
}

main().catch((error: unknown) => {
  console.error("[worker] fatal", error);
  process.exit(1);
});
