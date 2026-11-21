import { fileURLToPath } from "node:url";
import { closeDatabase, createDatabase, runMigrations } from "@better-rewards/app/db";
import {
  type JobDeps,
  runApproveDueJob,
  runMaintenanceJob,
  runPayoutBatchJob,
  runStripeEventJob,
  runWebhookDeliveryJob,
} from "@better-rewards/app/jobs";
import { createBoss, ensureQueues, QUEUES, type QueueName } from "@better-rewards/app/queue";
import { createStripeClient, createStripeGateway } from "@better-rewards/app/stripe";
import type { PgBoss } from "pg-boss";
import { parseWorkerEnv, type WorkerEnv } from "./env";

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

async function setSchedule(boss: PgBoss, name: QueueName, cron: string, data: object = {}) {
  if (cron) await boss.schedule(name, cron, data, { tz: "UTC" });
  else await boss.unschedule(name);
}

async function work(env: WorkerEnv): Promise<void> {
  const db = createDatabase(env.DATABASE_URL, { max: env.WORKER_CONCURRENCY + 2 });
  const boss = createBoss(env.DATABASE_URL, { supervise: true });
  boss.on("error", (error) => console.error("[worker] queue error", error));
  await boss.start();
  await ensureQueues(boss);

  const deps: JobDeps = {
    db,
    gateway: env.STRIPE_API_KEY
      ? createStripeGateway(createStripeClient(env.STRIPE_API_KEY))
      : null,
    jobs: { send: (name, data, options) => boss.send(name, data, options ?? {}) },
    authSecret: env.AUTH_SECRET,
    fetch: globalThis.fetch,
    now: () => new Date(),
  };

  const options = { localConcurrency: env.WORKER_CONCURRENCY };
  await boss.work<{ eventId: string }>(QUEUES.stripeEvent, options, async ([job]) =>
    job ? runStripeEventJob(deps, job.data.eventId) : null,
  );
  await boss.work(QUEUES.approveDue, async () => runApproveDueJob(deps));
  await boss.work(QUEUES.payoutBatch, async () => runPayoutBatchJob(deps, env.PAYOUT_ADAPTER));
  await boss.work(QUEUES.webhookDelivery, async () => runWebhookDeliveryJob(deps));
  await boss.work(QUEUES.maintenance, async () => runMaintenanceJob(deps));

  await setSchedule(boss, QUEUES.approveDue, env.APPROVE_CRON);
  await setSchedule(boss, QUEUES.webhookDelivery, env.WEBHOOK_DELIVERY_CRON);
  await setSchedule(boss, QUEUES.maintenance, env.MAINTENANCE_CRON);
  await setSchedule(boss, QUEUES.payoutBatch, env.PAYOUT_BATCH_CRON);
  console.info("[worker] started");

  const shutdown = async (signal: string) => {
    console.info(`[worker] ${signal} received, stopping`);
    await boss.stop({ graceful: true, timeout: 30_000 });
    await closeDatabase(db);
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

async function main(): Promise<void> {
  if (process.argv[2] === "migrate") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    await migrate(url);
    return;
  }
  await work(parseWorkerEnv(process.env));
}

main().catch((error: unknown) => {
  console.error("[worker] fatal", error);
  process.exit(1);
});
