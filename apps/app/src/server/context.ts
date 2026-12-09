import type { PgBoss } from "pg-boss";
import type Stripe from "stripe";
import { type Auth, createAuth } from "./auth/auth";
import { createDatabase, type Database } from "./db/index";
import { createMailerFromEnv, type Mailer } from "./email/mailer";
import { type Env, getEnv } from "./env";
import { createBoss, ensureQueues, type JobSender, QUEUES, withBoss } from "./queue";
import { currentScope, isServerless, noteQueuedJob, onVercel, type RequestScope } from "./runtime";
import { type NetworkConfig, networkConfig } from "./services/network";
import { createStripeAccount, type StripeAccount } from "./billing/providers/stripe/account";
import {
  readStripeCredentials,
  type StripeCredentials,
} from "./billing/providers/stripe/credentials";
import {
  createStripeClient,
  createStripeGateway,
  type StripeGateway,
} from "./billing/providers/stripe/gateway";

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
  /** Null unless NETWORK_PRIVATE_KEY is set (the integration is optional). */
  network: NetworkConfig | null;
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
  };
}

function createContext(env: Env, scope: RequestScope | undefined): AppContext {
  const serverless = isServerless();
  // Few connections per request or function instance: Hyperdrive or Neon's pooler is behind.
  const db = createDatabase(env.DATABASE_URL, serverless ? { max: 5 } : {});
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
    jobs: serverless
      ? createServerlessJobSender(env.DATABASE_URL)
      : createJobSender(env.DATABASE_URL),
    mailer,
    auth: createAuth({ db, env, mailer }),
    network: networkConfig(env),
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

/** The URL to register in the Stripe Dashboard as the webhook endpoint. */
export function stripeWebhookUrl(appUrl: string): string {
  return new URL("/api/stripe/webhook", appUrl).toString();
}

/** Stripe access for one request, from the environment or the credentials saved in setup. */
export type StripeClients = {
  credentials: StripeCredentials;
  /** Null until an API key is configured. */
  stripe: Stripe | null;
  gateway: StripeGateway | null;
  /** Setup checks, catalog import, coupons, promotion codes and the webhook endpoint. */
  account: StripeAccount | null;
  /** Verifies webhook signatures; works without an API key. */
  webhookVerifier: Stripe;
};

// Credentials can change at runtime (pasted on the setup page). Other instances of a
// serverless deployment pick a change up within this many milliseconds.
const STRIPE_CACHE_MS = 15_000;
let stripeCache: { at: number; value: Promise<StripeClients> } | undefined;
let clientCache: { apiKey: string; stripe: Stripe } | undefined;
let verifier: Stripe | undefined;

async function loadStripeClients(ctx: AppContext): Promise<StripeClients> {
  const credentials = await readStripeCredentials(ctx.db, ctx.env);
  const apiKey = credentials.apiKey;
  if (apiKey && clientCache?.apiKey !== apiKey) {
    clientCache = { apiKey, stripe: createStripeClient(apiKey) };
  }
  const stripe = apiKey && clientCache ? clientCache.stripe : null;
  // Signature verification only uses the webhook secret, never the key.
  verifier ??= createStripeClient("sk_unconfigured");
  return {
    credentials,
    stripe,
    gateway: stripe ? createStripeGateway(stripe) : null,
    account: stripe ? createStripeAccount(stripe, stripeWebhookUrl(ctx.env.APP_URL)) : null,
    webhookVerifier: stripe ?? verifier,
  };
}

// On Cloudflare the pending lookup stays within its request: another request must not wait on
// a promise this one's database query resolves.
const scopedStripe = new WeakMap<RequestScope, Promise<StripeClients>>();

export function getStripe(ctx: AppContext = getContext()): Promise<StripeClients> {
  const scope = currentScope();
  if (scope) {
    let value = scopedStripe.get(scope);
    if (!value) {
      value = loadStripeClients(ctx);
      scopedStripe.set(scope, value);
    }
    return value;
  }
  const now = Date.now();
  if (stripeCache && now - stripeCache.at < STRIPE_CACHE_MS) return stripeCache.value;
  const value = loadStripeClients(ctx).catch((error: unknown) => {
    stripeCache = undefined;
    throw error;
  });
  stripeCache = { at: now, value };
  return value;
}

/** After saving or removing credentials, so this instance uses them on the next call. */
export function invalidateStripe(): void {
  stripeCache = undefined;
}
