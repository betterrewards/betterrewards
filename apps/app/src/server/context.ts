import type { PgBoss } from "pg-boss";
import type Stripe from "stripe";
import { type Auth, createAuth } from "./auth/auth";
import { createDatabase, type Database } from "./db/index";
import { createSmtpMailer, type Mailer } from "./email/mailer";
import { type Env, getEnv } from "./env";
import { createBoss, ensureQueues, type JobSender, QUEUES } from "./queue";
import { type NetworkConfig, networkConfig } from "./services/network";
import { createStripeAccount, type StripeAccount } from "./stripe/account";
import { readStripeCredentials, type StripeCredentials } from "./stripe/credentials";
import { createStripeClient, createStripeGateway, type StripeGateway } from "./stripe/gateway";

/** Process-wide singletons for request handlers. Created on first use. */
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

export function getContext(): AppContext {
  if (context) return context;
  const env = getEnv();
  const db = createDatabase(env.DATABASE_URL);
  const mailer = createSmtpMailer(env);
  context = {
    env,
    db,
    jobs: createJobSender(env.DATABASE_URL),
    mailer,
    auth: createAuth({ db, env, mailer }),
    network: networkConfig(env),
  };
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

export function getStripe(ctx: AppContext = getContext()): Promise<StripeClients> {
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
