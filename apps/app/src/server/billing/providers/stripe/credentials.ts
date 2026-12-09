import type { Database } from "../../../db/index";
import { configString, providerConfigStore } from "../../../provider-config";
export { isPublicHttpsUrl } from "../../../url-safety";

// The owner's Stripe credentials: the restricted API key and the webhook signing secret.
// Stored in the unified `billing_provider_configs` table (`provider = "stripe"`), encrypted at
// rest with AES-256-GCM under a key derived from AUTH_SECRET. Environment variables win, so
// infrastructure-as-code setups keep working unchanged.

export const stripeConfigStore = providerConfigStore("billing", "stripe");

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

export type StripePermissionState = {
  permissions: Record<string, boolean> | null;
  checkedAt: Date | null;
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

export function extractStripePermissions(config: Record<string, unknown>): StripePermissionState {
  const rawPerms = config.permissions;
  let permissions: Record<string, boolean> | null = null;
  if (typeof rawPerms === "object" && rawPerms !== null && !Array.isArray(rawPerms)) {
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(rawPerms)) {
      if (typeof value === "boolean") out[key] = value;
    }
    if (Object.keys(out).length > 0) permissions = out;
  }
  const checkedRaw = configString(config, "permissionsCheckedAt");
  const checkedAt = checkedRaw ? new Date(checkedRaw) : null;
  return {
    permissions,
    checkedAt: checkedAt && !Number.isNaN(checkedAt.getTime()) ? checkedAt : null,
  };
}

export async function readStripePermissions(db: Database): Promise<StripePermissionState> {
  const state = await stripeConfigStore.readState(db);
  return state ? extractStripePermissions(state.config) : { permissions: null, checkedAt: null };
}

export async function writeStripePermissions(
  db: Database,
  permissions: Record<string, boolean> | null,
  checkedAt: Date | null = new Date(),
): Promise<void> {
  const now = checkedAt ?? new Date();
  await stripeConfigStore.patchConfig(
    db,
    {
      permissions,
      permissionsCheckedAt: checkedAt ? checkedAt.toISOString() : null,
    },
    now,
  );
}

export async function readStripeCredentials(
  db: Database,
  env: StripeCredentialEnv,
): Promise<StripeCredentials> {
  const row = await stripeConfigStore.read(db, env);
  const storedKey = row?.secrets.apiKey ?? null;
  const storedSecret = row?.secrets.webhookSecret ?? null;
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
    webhookEndpointId: row ? configString(row.config, "webhookEndpointId") : null,
    undecryptable: Boolean(row?.undecryptable),
  };
}
