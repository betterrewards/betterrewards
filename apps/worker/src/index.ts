import { fileURLToPath } from "node:url";
import { closeDatabase, createDatabase, runMigrations } from "@betterrewards/app/db";
import {
  type JobDeps,
  runApproveDueJob,
  runMaintenanceJob,
  runNetworkReportJob,
  runNetworkSyncJob,
  runNotificationJob,
  runPayoutBatchJob,
  runPayoutScheduleJob,
  runProgramSweepJob,
  runStripeEventJob,
  runWebhookDeliveryJob,
} from "@betterrewards/app/jobs";
import { createSmtpMailer } from "@betterrewards/app/mailer";
import { networkConfig } from "@betterrewards/app/network";
import { createOwner } from "@betterrewards/app/owner";
import { generateKeyPairStrings } from "@betterrewards/protocol";
import { createBoss, ensureQueues, QUEUES, type QueueName } from "@betterrewards/app/queue";
import { createStripeClient, createStripeGateway } from "@betterrewards/app/stripe";
import { createStripeAccount } from "@betterrewards/app/stripe-account";
import { readStripeCredentials } from "@betterrewards/app/stripe-credentials";
import type { PgBoss } from "pg-boss";
import { parseWorkerEnv, type WorkerEnv } from "./env";

// Commands (same Docker image as the app):
//   node worker/index.mjs migrate                               apply migrations, then exit
//   node worker/index.mjs create-owner <email> [--replace]      set the instance owner, then exit
//   node worker/index.mjs create-network-key                    print a NETWORK_PRIVATE_KEY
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

/** Prints a fresh Ed25519 key for the optional network connection. Nothing is stored. */
async function createNetworkKey(): Promise<void> {
  const { privateKey, publicKey } = await generateKeyPairStrings();
  console.info(`NETWORK_PRIVATE_KEY=${privateKey}`);
  console.error(`# public key (registered with the network on connect): ${publicKey}`);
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
    // Filled (and kept current) by refreshStripe: the key may be pasted on the setup page.
    gateway: null,
    account: null,
    jobs: { send: (name, data, options) => boss.send(name, data, options ?? {}) },
    authSecret: env.AUTH_SECRET,
    fetch: globalThis.fetch,
    now: () => new Date(),
    network:
      env.APP_URL && env.NETWORK_PRIVATE_KEY
        ? networkConfig({
            APP_URL: env.APP_URL,
            NETWORK_URL: env.NETWORK_URL,
            NETWORK_PRIVATE_KEY: env.NETWORK_PRIVATE_KEY,
            NETWORK_PREVIOUS_PRIVATE_KEY: env.NETWORK_PREVIOUS_PRIVATE_KEY,
          })
        : null,
    mailer:
      env.SMTP_HOST && env.EMAIL_FROM
        ? createSmtpMailer({
            SMTP_HOST: env.SMTP_HOST,
            SMTP_PORT: env.SMTP_PORT,
            SMTP_SECURE: env.SMTP_SECURE ?? env.SMTP_PORT === 465,
            SMTP_USER: env.SMTP_USER,
            SMTP_PASSWORD: env.SMTP_PASSWORD,
            EMAIL_FROM: env.EMAIL_FROM,
          })
        : null,
    appUrl: env.APP_URL ?? null,
  };

  // The Stripe key comes from STRIPE_API_KEY or from the setup page (stored encrypted), and
  // can change while the worker runs. Re-read it at most every 15 seconds, before each job.
  let stripeCheckedAt = 0;
  let stripeKey: string | null = null;
  async function refreshStripe(): Promise<void> {
    if (Date.now() - stripeCheckedAt < 15_000) return;
    stripeCheckedAt = Date.now();
    const { apiKey } = await readStripeCredentials(db, env);
    if (apiKey === stripeKey) return;
    stripeKey = apiKey;
    const client = apiKey ? createStripeClient(apiKey) : null;
    deps.gateway = client ? createStripeGateway(client) : null;
    // The webhook URL is only used by the setup page's check, which the worker never runs.
    deps.account = client ? createStripeAccount(client, "") : null;
  }
  await refreshStripe();
  const withStripe =
    <A extends unknown[], R>(handler: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await refreshStripe();
      return handler(...args);
    };

  const options = { localConcurrency: env.WORKER_CONCURRENCY };
  await boss.work<{ eventId: string }>(
    QUEUES.stripeEvent,
    options,
    withStripe(async ([job]) => (job ? runStripeEventJob(deps, job.data.eventId) : null)),
  );
  await boss.work(QUEUES.approveDue, async () => runApproveDueJob(deps));
  await boss.work(QUEUES.payoutBatch, async () => runPayoutBatchJob(deps));
  await boss.work(QUEUES.payoutSchedule, async () => runPayoutScheduleJob(deps));
  await boss.work(QUEUES.webhookDelivery, async () => runWebhookDeliveryJob(deps));
  await boss.work(QUEUES.maintenance, async () => runMaintenanceJob(deps));
  await boss.work(
    QUEUES.programSweep,
    withStripe(async () => runProgramSweepJob(deps)),
  );
  await boss.work(QUEUES.networkSync, async () => runNetworkSyncJob(deps));
  await boss.work(QUEUES.networkReport, async () => runNetworkReportJob(deps));
  await boss.work(QUEUES.notification, options, async ([job]) =>
    job ? runNotificationJob(deps, job.data) : null,
  );

  await setSchedule(boss, QUEUES.approveDue, env.APPROVE_CRON);
  await setSchedule(boss, QUEUES.webhookDelivery, env.WEBHOOK_DELIVERY_CRON);
  await setSchedule(boss, QUEUES.maintenance, env.MAINTENANCE_CRON);
  await setSchedule(boss, QUEUES.programSweep, env.PROGRAM_SWEEP_CRON);
  await setSchedule(boss, QUEUES.payoutBatch, env.PAYOUT_BATCH_CRON);
  await setSchedule(boss, QUEUES.payoutSchedule, env.PAYOUT_SCHEDULE_CRON);
  // Network jobs are no-ops unless connected (either via OAuth in DB or NETWORK_PRIVATE_KEY).
  const canConnectNetwork = Boolean(env.APP_URL);
  await setSchedule(boss, QUEUES.networkSync, canConnectNetwork ? env.NETWORK_SYNC_CRON : "");
  await setSchedule(boss, QUEUES.networkReport, canConnectNetwork ? env.NETWORK_REPORT_CRON : "");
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
  if (command === "create-network-key") return createNetworkKey();
  if (command === "migrate" || command === "create-owner") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new UsageError("DATABASE_URL is required");
    await (command === "migrate" ? migrate(url) : setOwner(url, args));
    return;
  }
  if (command) {
    throw new UsageError(
      `Unknown command "${command}" (expected migrate, create-owner or create-network-key)`,
    );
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
