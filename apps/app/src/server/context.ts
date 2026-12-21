import type { PgBoss } from "pg-boss";
import { type Auth, createAuth } from "./auth/auth";
import { closeDatabase, createDatabase, type Database } from "./db/index";
import { createMailerFromEnv, type Mailer } from "./email/mailer";
import { type Env, getEnv } from "./env";
import { createBoss, ensureQueues, type JobSender, QUEUES, withBoss } from "./queue";
import {
  currentScope,
  noteQueuedJob,
  onVercel,
  type RequestScope,
  usesInlineJobs,
} from "./runtime";

/**
 * What request handlers use. In Docker: process-wide singletons, created on first use. On
 * Cloudflare: created per request (connections must not outlive it), see server/runtime.ts.
 */
export type AppContext = {
  env: Env;
  db: Database;
  jobs: JobSender;
  mailer: Mailer;
  auth: Auth;
};

let context: AppContext | undefined;

function createJobSender(connectionString: string): JobSender {
  let started: Promise<PgBoss> | undefined;
  const boss = () => {
    started ??= (async () => {
      const instance = await createBoss(connectionString, { supervise: false }).start();
      await ensureQueues(instance);
      return instance;
    })();
    return started;
  };
  return {
    async send(name, data, options) {
      if (!Object.values(QUEUES).includes(name)) throw new Error(`Unknown queue ${name}`);
      return (await boss()).send(name, data, options);
    },
    async sendMany(name, jobs) {
      return (await boss()).insert(name, [...jobs]);
    },
  };
}

/**
 * Serverless (Cloudflare, Vercel): a short-lived pg-boss per send, and the queue is noted so
 * the job is worked off right after the response instead of at the next cron tick.
 */
function createServerlessJobSender(connectionString: string): JobSender {
  return {
    async send(name, data, options) {
      if (!Object.values(QUEUES).includes(name)) throw new Error(`Unknown queue ${name}`);
      const id = await withBoss(connectionString, (boss) => boss.send(name, data, options ?? {}));
      noteQueuedJob(name);
      return id;
    },
    async sendMany(name, jobs) {
      const ids = await withBoss(connectionString, (boss) => boss.insert(name, [...jobs]));
      noteQueuedJob(name);
      return ids;
    },
  };
}

function createContext(env: Env, scope: RequestScope | undefined): AppContext {
  const inlineJobs = usesInlineJobs(env);
  // Few connections per request/instance when running serverless or inline against Neon/poolers.
  const db = createDatabase(env.DATABASE_URL, inlineJobs ? { max: 5 } : {});
  if (onVercel()) {
    // Closes idle connections before Vercel suspends the function.
    void import("@vercel/functions").then(({ attachDatabasePool }) =>
      attachDatabasePool(db.$client),
    );
  }
  const mailer = createMailerFromEnv(env, { email: scope?.bindings.EMAIL });
  return {
    env,
    db,
    jobs: inlineJobs
      ? createServerlessJobSender(env.DATABASE_URL)
      : createJobSender(env.DATABASE_URL),
    mailer,
    auth: createAuth({ db, env, mailer }),
  };
}

const isAppContext = (value: unknown): value is AppContext =>
  typeof value === "object" && value !== null && "db" in value && "auth" in value;

export function getContext(): AppContext {
  const scope = currentScope();
  if (scope) {
    if (isAppContext(scope.context)) return scope.context;
    const created = createContext(scope.env, scope);
    scope.context = created;
    return created;
  }
  context ??= createContext(getEnv(), undefined);
  return context;
}

/** Closes the database pool of the current request/cron scope, if one was created (Cloudflare). */
export async function closeScopedContext(): Promise<void> {
  const scope = currentScope();
  if (!scope || !isAppContext(scope.context)) return;
  const { db } = scope.context;
  scope.context = undefined;
  await closeDatabase(db);
}
