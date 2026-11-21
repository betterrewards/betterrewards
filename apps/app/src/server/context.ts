import type { PgBoss } from "pg-boss";
import type Stripe from "stripe";
import { type Auth, createAuth } from "./auth/auth";
import { createDatabase, type Database } from "./db/index";
import { createSmtpMailer, type Mailer } from "./email/mailer";
import { type Env, getEnv } from "./env";
import { createBoss, type JobSender, QUEUES } from "./queue";
import { createStripeClient, createStripeGateway, type StripeGateway } from "./stripe/gateway";

/** Process-wide singletons for request handlers. Created on first use. */
export type AppContext = {
  env: Env;
  db: Database;
  jobs: JobSender;
  /** Null until STRIPE_API_KEY is configured. */
  stripe: Stripe | null;
  gateway: StripeGateway | null;
  /** Verifies webhook signatures; works without an API key. */
  webhookVerifier: Stripe;
  mailer: Mailer;
  auth: Auth;
};

let context: AppContext | undefined;

function createJobSender(connectionString: string): JobSender {
  let started: Promise<PgBoss> | undefined;
  const boss = () => {
    started ??= createBoss(connectionString, { supervise: false }).start();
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
  const stripe = env.STRIPE_API_KEY ? createStripeClient(env.STRIPE_API_KEY) : null;
  const db = createDatabase(env.DATABASE_URL);
  const mailer = createSmtpMailer(env);
  context = {
    env,
    db,
    jobs: createJobSender(env.DATABASE_URL),
    stripe,
    gateway: stripe ? createStripeGateway(stripe) : null,
    // Signature verification only uses the webhook secret, never the key.
    webhookVerifier: stripe ?? createStripeClient("sk_unconfigured"),
    mailer,
    auth: createAuth({ db, env, mailer }),
  };
  return context;
}
