import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";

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
  STRIPE_API_KEY?: string | undefined;
  STRIPE_WEBHOOK_SECRET?: string | undefined;
};

/** Restricted keys only: they can be limited to what betterrewards needs. */
export const RESTRICTED_KEY_PATTERN = /^rk_(live|test)_[A-Za-z0-9]{10,}$/;
export const WEBHOOK_SECRET_PATTERN = /^whsec_[A-Za-z0-9+/=_-]{10,}$/;

function key(authSecret: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", authSecret, "betterrewards", "betterrewards:stripe-credentials", 32),
  );
}

export function encryptStripeSecret(authSecret: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(authSecret), iv);
  const body = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${iv.toString("base64url")}.${body.toString("base64url")}`;
}

/** Null when the value cannot be decrypted (for example after AUTH_SECRET changed). */
export function decryptStripeSecret(authSecret: string, value: string): string | null {
  try {
    const [ivPart, bodyPart] = value.split(".");
    if (!ivPart || !bodyPart) return null;
    const body = Buffer.from(bodyPart, "base64url");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(authSecret),
      Buffer.from(ivPart, "base64url"),
    );
    decipher.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([
      decipher.update(body.subarray(0, body.length - 16)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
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
  const storedKey = row?.apiKey ? decryptStripeSecret(env.AUTH_SECRET, row.apiKey) : null;
  const storedSecret = row?.webhookSecret
    ? decryptStripeSecret(env.AUTH_SECRET, row.webhookSecret)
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

/** Whether Stripe can deliver webhooks to this URL (public https, not a local address). */
export function isPublicHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const host = url.hostname;
    return !(
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === "[::1]"
    );
  } catch {
    return false;
  }
}
