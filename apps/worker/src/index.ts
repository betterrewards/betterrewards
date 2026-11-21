import { PgBoss } from "pg-boss";
import { parseWorkerEnv } from "./env";

// Background jobs: approve-after-hold, payout batch generation, outbound webhook delivery.
// Job handlers are registered in later phases; this entry point owns the queue lifecycle.
async function main(): Promise<void> {
  const env = parseWorkerEnv(process.env);
  const boss = new PgBoss({ connectionString: env.DATABASE_URL, schema: "pgboss" });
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

main().catch((error: unknown) => {
  console.error("[worker] fatal", error);
  process.exit(1);
});
