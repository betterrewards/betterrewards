import { fileURLToPath } from "node:url";
import { closeDatabase, createDatabase, runMigrations } from "@betterrewards/app/db";
import {
  claimTickWindow,
  createJobHandlers,
  type JobDeps,
  jobSchedules,
  runTick,
} from "@betterrewards/app/jobs";
import { networkConfig } from "@betterrewards/app/network";
import { createOwner } from "@betterrewards/app/owner";
import { generateKeyPairStrings } from "@betterrewards/protocol";
import {
  createBoss,
  ensureQueues,
  QUEUES,
  type QueueName,
  withBoss,
} from "@betterrewards/app/queue";
import type { PgBoss } from "pg-boss";
import { parseWorkerEnv, workerMailer, type WorkerEnv } from "./env";

// Commands (same Docker image as the app):
//   node worker/index.mjs migrate                               apply migrations, then exit
//   node worker/index.mjs create-owner <email> [--replace]      set the instance owner, then exit
//   node worker/index.mjs create-network-key                    print a NETWORK_PRIVATE_KEY
//   node worker/index.mjs tick                                  run one scheduled tick, then exit
//   node worker/index.mjs                                       run background jobs
// The build copies the SQL migrations next to the bundle (dist/migrations).
const MIGRATIONS_FOLDER =
  process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL("./migrations", import.meta.url));

async function migrate(databaseUrl: string): Promise<void> {
  const db = createDatabase(databaseUrl, { max: 1 });
  try {
    await runMigrations(db, MIGRATIONS_FOLDER);
  } finally {
    await closeDatabase(db);
  }
  // The job queues too: a Docker worker would create them on start, a Cloudflare Worker does not.
  const boss = createBoss(databaseUrl, { supervise: false });
  boss.on("error", (error) => console.error("[migrate] queue error", error));
  await boss.start();
  try {
    await ensureQueues(boss);
  } finally {
    await boss.stop({ graceful: false });
  }
  console.info("[migrate] database is up to date");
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

function makeJobDeps(
  db: ReturnType<typeof createDatabase>,
  send: JobDeps["jobs"]["send"],
  env: WorkerEnv,
): JobDeps {
  return {
    db,
    jobs: { send },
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
            NETWORK_REGISTRATION_CODE: env.NETWORK_REGISTRATION_CODE,
          })
        : null,
    mailer: workerMailer(env),
    appUrl: env.APP_URL ?? null,
    env,
  };
}

/** One-shot tick for external schedulers (K8s CronJob, Fly scheduled machine, system cron). */
async function tick(env: WorkerEnv): Promise<void> {
  const db = createDatabase(env.DATABASE_URL, { max: 4 });
  try {
    const now = new Date();
    const since = await claimTickWindow(db, now);
    const result = await withBoss(env.DATABASE_URL, async (boss) => {
      const deps = makeJobDeps(
        db,
        (name, data, options) => boss.send(name, data, options ?? {}),
        env,
      );
      return runTick(boss, createJobHandlers(deps), {
        now,
        since,
        schedules: jobSchedules(env, { appUrl: env.APP_URL }),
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

  const db = createDatabase(env.DATABASE_URL, { max: env.WORKER_CONCURRENCY + 2 });
  const boss = createBoss(env.DATABASE_URL, { supervise: true });
  boss.on("error", (error) => console.error("[worker] queue error", error));
  await boss.start();
  await ensureQueues(boss);

  const deps = makeJobDeps(db, (name, data, options) => boss.send(name, data, options ?? {}), env);
  // NETWORK_REGISTRATION_CODE: register now, not at the next scheduled sync (a no-op once done).
  if (deps.network?.registrationCode) {
    await boss.send(QUEUES.networkSync, {}, { singletonKey: "network-sync" });
  }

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

  for (const schedule of jobSchedules(env, { appUrl: env.APP_URL })) {
    await setSchedule(boss, schedule.queue, schedule.cron);
  }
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
  if (command === "tick") {
    await tick(parseWorkerEnv(process.env));
    return;
  }
  if (command) {
    throw new UsageError(
      `Unknown command "${command}" (expected migrate, create-owner, create-network-key or tick)`,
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
