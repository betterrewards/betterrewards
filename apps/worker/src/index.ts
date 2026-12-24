import { fileURLToPath } from "node:url";
import {
  closeDatabase,
  createDatabase,
  type DatabaseTarget,
  grantAppRole,
  runMigrations,
} from "@betterrewards/app/db";
import {
  claimTickWindow,
  createJobHandlers,
  type JobDeps,
  jobSchedules,
  runTick,
} from "@betterrewards/app/jobs";
import { createOwner } from "@betterrewards/app/owner";
import {
  createBoss,
  ensureQueues,
  QUEUES,
  type QueueName,
  withBoss,
} from "@betterrewards/app/queue";
import { resetSecondFactor } from "@betterrewards/app/second-factor";
import { DEFAULT_TENANT, tenantIdSchema } from "@betterrewards/app/tenant";
import type { PgBoss } from "pg-boss";
import { parseWorkerEnv, workerMailer, type WorkerEnv } from "./env";

// Commands (same Docker image as the app):
//   node worker/index.mjs migrate                               apply migrations, then exit;
//                                                               for a shared database, let
//                                                               APP_DATABASE_ROLE use it
//   node worker/index.mjs create-owner <email> [--replace]      set the instance owner, then exit
//   node worker/index.mjs reset-two-step <email>                turn off someone's two-step
//                                                               verification, then exit
//   node worker/index.mjs tick                                  run one scheduled tick, then exit
//   node worker/index.mjs                                       run background jobs
// The build copies the SQL migrations next to the bundle (dist/migrations).
const MIGRATIONS_FOLDER =
  process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL("./migrations", import.meta.url));

async function migrate(databaseUrl: string, appRole: string | undefined): Promise<void> {
  const target: DatabaseTarget = { DATABASE_URL: databaseUrl, TENANT_ID: DEFAULT_TENANT };
  const db = createDatabase(target, { max: 1 });
  try {
    await runMigrations(db, MIGRATIONS_FOLDER);
  } finally {
    await closeDatabase(db);
  }
  // The job queues too: a Docker worker would create them on start, a Cloudflare Worker does not.
  const boss = createBoss(target, { supervise: false });
  boss.on("error", (error) => console.error("[migrate] queue error", error));
  await boss.start();
  try {
    await ensureQueues(boss);
  } finally {
    await boss.stop({ graceful: false });
  }
  if (appRole) {
    const owner = createDatabase(target, { max: 1 });
    try {
      await grantAppRole(owner, appRole);
    } finally {
      await closeDatabase(owner);
    }
  }
  console.info("[migrate] database is up to date");
}

/** Sets the instance owner. They then sign in at APP_URL with a magic link or Google. */
async function setOwner(target: DatabaseTarget, args: string[]): Promise<void> {
  const email = args.find((arg) => !arg.startsWith("--"));
  if (!email) throw new UsageError("Usage: create-owner <email> [--replace]");
  const db = createDatabase(target, { max: 1 });
  try {
    const result = await createOwner(db, email, { replace: args.includes("--replace") });
    const demoted = result.demoted.length ? ` (now admin: ${result.demoted.join(", ")})` : "";
    console.info(`[create-owner] ${result.email} is the owner (${result.outcome})${demoted}`);
    console.info("[create-owner] sign in with this email at APP_URL");
  } finally {
    await closeDatabase(db);
  }
}

/** For someone who lost their authenticator app and recovery codes; they sign in by email again. */
async function resetTwoStep(target: DatabaseTarget, args: string[]): Promise<void> {
  const [email] = args;
  if (!email) throw new UsageError("Usage: reset-two-step <email>");
  const db = createDatabase(target, { max: 1 });
  try {
    const result = await resetSecondFactor(db, email);
    console.info(`[reset-two-step] two-step verification is off for ${result.email}`);
  } finally {
    await closeDatabase(db);
  }
}

async function setSchedule(boss: PgBoss, name: QueueName, cron: string, data: object = {}) {
  if (cron) await boss.schedule(name, cron, data, { tz: "UTC" });
  else await boss.unschedule(name);
}

/** Queues of jobs that no longer exist; their schedules would keep adding jobs nobody works. */
const RETIRED_QUEUES = ["network-sync", "network-report"];

async function retireQueues(boss: PgBoss): Promise<void> {
  for (const name of RETIRED_QUEUES) {
    try {
      await boss.unschedule(name);
      await boss.deleteQueue(name);
    } catch (error) {
      console.warn(`[worker] could not remove the retired queue ${name}`, error);
    }
  }
}

function makeJobDeps(
  db: ReturnType<typeof createDatabase>,
  send: JobDeps["jobs"]["send"],
  env: WorkerEnv,
): JobDeps {
  return {
    db,
    jobs: { send },
    authSecret: env.AUTH_SECRET,
    previousAuthSecret: env.PREVIOUS_AUTH_SECRET,
    fetch: globalThis.fetch,
    now: () => new Date(),
    allowPrivateWebhooks: env.ALLOW_PRIVATE_WEBHOOK_URLS,
    mailer: workerMailer(env),
    appUrl: env.APP_URL ?? null,
    poweredBy: env.POWERED_BY,
    trackingDomain: env.TRACKING_DOMAIN,
    env,
  };
}

/** One-shot tick for external schedulers (K8s CronJob, Fly scheduled machine, system cron). */
async function tick(env: WorkerEnv): Promise<void> {
  const db = createDatabase(env, { max: 4 });
  try {
    const now = new Date();
    const since = await claimTickWindow(db, now);
    const result = await withBoss(env, async (boss) => {
      const deps = makeJobDeps(
        db,
        (name, data, options) => boss.send(name, data, options ?? {}),
        env,
      );
      return runTick(boss, createJobHandlers(deps), {
        now,
        since,
        schedules: jobSchedules(env),
        supervise: true,
        deadline: Date.now() + 120_000,
      });
    });
    console.info(
      `[worker] tick: scheduled ${result.scheduled.join(", ") || "none"}; ` +
        `${result.completed} done, ${result.failed} failed`,
    );
  } finally {
    await closeDatabase(db);
  }
}

async function work(env: WorkerEnv): Promise<void> {
  if (env.JOBS_MODE === "inline") {
    console.info(
      "[worker] JOBS_MODE=inline: background jobs run inside the app container; worker idle (no DB polling)",
    );
    const keepAlive = setInterval(() => {}, 24 * 60 * 60 * 1000);
    const stop = () => {
      clearInterval(keepAlive);
      process.exit(0);
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    return;
  }

  const db = createDatabase(env, { max: env.WORKER_CONCURRENCY + 2 });
  const boss = createBoss(env, { supervise: true });
  boss.on("error", (error) => console.error("[worker] queue error", error));
  await boss.start();
  await ensureQueues(boss);

  const deps = makeJobDeps(db, (name, data, options) => boss.send(name, data, options ?? {}), env);

  // Payments and emails may run a few at a time; the scheduled jobs one at a time.
  const options = { localConcurrency: env.WORKER_CONCURRENCY };
  const concurrent = new Set<QueueName>([QUEUES.stripeEvent, QUEUES.notification]);
  const handlers = createJobHandlers(deps);
  for (const name of Object.values(QUEUES)) {
    await boss.work<object>(
      name,
      concurrent.has(name) ? options : {},
      // Billing connectors read their credentials per job (cached briefly): a key pasted on the
      // setup page reaches the worker without a restart.
      async ([job]) => (job ? handlers[name](job.data) : null),
    );
  }

  for (const schedule of jobSchedules(env)) {
    await setSchedule(boss, schedule.queue, schedule.cron);
  }
  await retireQueues(boss);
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
  if (command === "migrate" || command === "create-owner" || command === "reset-two-step") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new UsageError("DATABASE_URL is required");
    if (command === "migrate") await migrate(url, process.env.APP_DATABASE_ROLE);
    else {
      const tenant = tenantIdSchema.parse(process.env.TENANT_ID);
      const target = { DATABASE_URL: url, TENANT_ID: tenant };
      await (command === "create-owner" ? setOwner : resetTwoStep)(target, args);
    }
    return;
  }
  if (command === "tick") {
    await tick(parseWorkerEnv(process.env));
    return;
  }
  if (command) {
    throw new UsageError(
      `Unknown command "${command}" (expected migrate, create-owner, reset-two-step or tick)`,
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
