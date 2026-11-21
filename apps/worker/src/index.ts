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
import { createOwner } from "@better-rewards/app/owner";
import { createBoss, ensureQueues, QUEUES, type QueueName } from "@better-rewards/app/queue";
import { createStripeClient, createStripeGateway } from "@better-rewards/app/stripe";
import type { PgBoss } from "pg-boss";
import { parseWorkerEnv, type WorkerEnv } from "./env";

// Commands (same Docker image as the app):
//   node worker/index.mjs migrate                               apply migrations, then exit
//   node worker/index.mjs create-owner <email> [--replace]      set the instance owner, then exit
//   node worker/index.mjs                                       run background jobs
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

/** Sets the instance owner. They then sign in at APP_URL with a magic link or Google. */
async function setOwner(databaseUrl: string, args: string[]): Promise<void> {
  const email = args.find((arg) => !arg.startsWith("--"));
  if (!email) throw new UsageError("Usage: create-owner <email> [--replace]");
  const db = createDatabase(databaseUrl, { max: 1 });
  try {
    const result = await createOwner(db, email, { replace: args.includes("--replace") });
    const demoted = result.demoted.length ? ` (now admin: ${result.demoted.join(", ")})` : "";
    console.info(`[create-owner] ${result.email} is the owner (${result.outcome})${demoted}`);
    console.info("[create-owner] sign in with this email at APP_URL");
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
  await boss.work(QUEUES.payoutBatch, async () => runPayoutBatchJob(deps));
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
  const [command, ...args] = process.argv.slice(2);
  if (command === "migrate" || command === "create-owner") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new UsageError("DATABASE_URL is required");
    await (command === "migrate" ? migrate(url) : setOwner(url, args));
    return;
  }
  if (command) {
    throw new UsageError(`Unknown command "${command}" (expected migrate or create-owner)`);
  }
  await work(parseWorkerEnv(process.env));
}

class UsageError extends Error {}

main().catch((error: unknown) => {
  // Expected failures (bad arguments, an owner already set) get a one-line message.
  const expected =
    error instanceof UsageError || (error instanceof Error && error.name === "ServiceError");
  if (expected) console.error(`[worker] ${error.message}`);
  else console.error("[worker] fatal", error);
  process.exit(1);
});
