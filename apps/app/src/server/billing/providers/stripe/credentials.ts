import { sealSecret, unsealSecret } from "../../../crypto";
import type { Database } from "../../../db/index";
import { settings } from "../../../db/schema/index";
export { isPublicHttpsUrl } from "../../../url-safety";

// The owner's Stripe credentials: the restricted API key and the webhook signing secret.
// Environment variables win, so infrastructure-as-code setups keep working unchanged. Otherwise
// the values pasted on the setup page are used, encrypted at rest with a key derived from
// AUTH_SECRET: a database dump alone does not reveal them.

export type CredentialSource = "environment" | "database";

export type StripeCredentials = {
  apiKey: string | null;
  apiKeySource: CredentialSource | null;
  /** Last four characters, safe to show. */
  apiKeyLast4: string | null;
  webhookSecret: string | null;
  webhookSecretSource: CredentialSource | null;
  /** The endpoint betterrewards created in Stripe, if any. */
  webhookEndpointId: string | null;
  /** A saved value no longer decrypts (AUTH_SECRET changed): it has to be entered again. */
  undecryptable: boolean;
};

export type StripeCredentialEnv = {
  AUTH_SECRET: string;
  PREVIOUS_AUTH_SECRET?: string | undefined;
  STRIPE_API_KEY?: string | undefined;
  STRIPE_WEBHOOK_SECRET?: string | undefined;
};

/** Restricted keys only: they can be limited to what betterrewards needs. */
export const RESTRICTED_KEY_PATTERN = /^rk_(live|test)_[A-Za-z0-9]{10,}$/;
export const WEBHOOK_SECRET_PATTERN = /^whsec_[A-Za-z0-9+/=_-]{10,}$/;

const STRIPE_SECRET_PURPOSE = "betterrewards:stripe-credentials";

export function encryptStripeSecret(authSecret: string, plaintext: string): string {
  return sealSecret(authSecret, STRIPE_SECRET_PURPOSE, plaintext);
}

/** Null when the value cannot be decrypted (for example after AUTH_SECRET changed). */
export function decryptStripeSecret(
  authSecret: string,
  value: string,
  previousAuthSecret?: string,
): string | null {
  return unsealSecret([authSecret, previousAuthSecret], STRIPE_SECRET_PURPOSE, value);
}

export async function readStripeCredentials(
  db: Pick<Database, "select">,
  env: StripeCredentialEnv,
): Promise<StripeCredentials> {
  const [row] = await db
    .select({
      apiKey: settings.stripeApiKeyEncrypted,
      last4: settings.stripeApiKeyLast4,
      webhookSecret: settings.stripeWebhookSecretEncrypted,
      endpointId: settings.stripeWebhookEndpointId,
    })
    .from(settings);
  const storedKey = row?.apiKey
    ? decryptStripeSecret(env.AUTH_SECRET, row.apiKey, env.PREVIOUS_AUTH_SECRET)
    : null;
  const storedSecret = row?.webhookSecret
    ? decryptStripeSecret(env.AUTH_SECRET, row.webhookSecret, env.PREVIOUS_AUTH_SECRET)
    : null;
  const undecryptable =
    (Boolean(row?.apiKey) && storedKey === null) ||
    (Boolean(row?.webhookSecret) && storedSecret === null);

  const apiKey = env.STRIPE_API_KEY ?? storedKey;
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET ?? storedSecret;
  return {
    apiKey,
    apiKeySource: env.STRIPE_API_KEY ? "environment" : storedKey ? "database" : null,
    apiKeyLast4: apiKey ? apiKey.slice(-4) : null,
    webhookSecret,
    webhookSecretSource: env.STRIPE_WEBHOOK_SECRET
      ? "environment"
      : storedSecret
        ? "database"
        : null,
    webhookEndpointId: row?.endpointId ?? null,
    undecryptable,
  };
}
