import type Stripe from "stripe";
import type { Database } from "../../../db/index";
import { currentScope, type RequestScope } from "../../../runtime";
import { billingWebhookUrl } from "../../connector";
import { createStripeAccount, type StripeAccount } from "./account";
import {
  readStripeCredentials,
  type StripeCredentialEnv,
  type StripeCredentials,
} from "./credentials";
import { createStripeClient, createStripeGateway, type StripeGateway } from "./gateway";

/** The URL to register in the Stripe Dashboard as the webhook endpoint. */
export function stripeWebhookUrl(appUrl: string): string {
  return billingWebhookUrl(appUrl, "stripe");
}

/** Stripe access, from the environment or the credentials saved in setup. */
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

export type StripeClientDeps = {
  db: Database;
  /** APP_URL is only needed to manage the webhook endpoint from the setup page. */
  env: StripeCredentialEnv & { APP_URL?: string | null | undefined };
};

// Credentials can change at runtime (pasted on the setup page). Other instances (a serverless
// deployment's, the Docker worker) pick a change up within this many milliseconds.
const STRIPE_CACHE_MS = 15_000;
type StripeKeyState = { credentials: StripeCredentials; stripe: Stripe | null };
let stripeCache: { at: number; value: Promise<StripeKeyState> } | undefined;
let clientCache: { apiKey: string; stripe: Stripe } | undefined;
let verifier: Stripe | undefined;

async function loadStripeKey(deps: StripeClientDeps): Promise<StripeKeyState> {
  const credentials = await readStripeCredentials(deps.db, deps.env);
  const apiKey = credentials.apiKey;
  if (apiKey && clientCache?.apiKey !== apiKey) {
    clientCache = { apiKey, stripe: createStripeClient(apiKey) };
  }
  return { credentials, stripe: apiKey && clientCache ? clientCache.stripe : null };
}

/** The clients around one key; cheap, so made per call (the webhook URL is the caller's). */
function clientsFor({ credentials, stripe }: StripeKeyState, appUrl: string | null | undefined) {
  // Signature verification only uses the webhook secret, never the key.
  verifier ??= createStripeClient("sk_unconfigured");
  return {
    credentials,
    stripe,
    gateway: stripe ? createStripeGateway(stripe) : null,
    account: stripe ? createStripeAccount(stripe, appUrl ? stripeWebhookUrl(appUrl) : "") : null,
    webhookVerifier: stripe ?? verifier,
  };
}

// On Cloudflare the pending lookup stays within its request: another request must not wait on
// a promise this one's database query resolves.
const scopedStripe = new WeakMap<RequestScope, Promise<StripeKeyState>>();

function stripeKey(deps: StripeClientDeps): Promise<StripeKeyState> {
  const scope = currentScope();
  if (scope) {
    let value = scopedStripe.get(scope);
    if (!value) {
      value = loadStripeKey(deps);
      scopedStripe.set(scope, value);
    }
    return value;
  }
  const now = Date.now();
  if (stripeCache && now - stripeCache.at < STRIPE_CACHE_MS) return stripeCache.value;
  const value = loadStripeKey(deps).catch((error: unknown) => {
    stripeCache = undefined;
    throw error;
  });
  stripeCache = { at: now, value };
  return value;
}

/** Stripe clients for this request (or, outside one, with a key at most 15 seconds old). */
export async function getStripe(deps: StripeClientDeps): Promise<StripeClients> {
  return clientsFor(await stripeKey(deps), deps.env.APP_URL);
}

/** After saving or removing credentials, so this instance uses them on the next call. */
export function invalidateStripe(): void {
  stripeCache = undefined;
}
