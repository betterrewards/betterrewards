import { payoutWebhookUrl } from "../../../../lib/payout-channels";
import type { Database } from "../../../db/index";
import type { Env } from "../../../env";
import {
  assertNotManagedByEnvironment,
  configString,
  type ProviderMode,
  providerConfigStore,
} from "../../../provider-config";
import { ServiceError } from "../../../services/errors";

const store = providerConfigStore("payout", "paypal");

export type PayPalEnv = Pick<
  Env,
  | "AUTH_SECRET"
  | "PREVIOUS_AUTH_SECRET"
  | "PAYPAL_CLIENT_ID"
  | "PAYPAL_CLIENT_SECRET"
  | "PAYPAL_WEBHOOK_ID"
  | "PAYPAL_MODE"
>;

export type PayPalResolvedConfig = {
  provider: "paypal";
  enabled: boolean;
  mode: ProviderMode;
  source: "environment" | "database" | "none";
  clientId: string | null;
  clientSecret: string | null;
  webhookId: string | null;
};

export type PayPalPublicView = {
  enabled: boolean;
  configured: boolean;
  mode: ProviderMode;
  source: "environment" | "database" | "none";
  clientIdLast4: string | null;
  webhookId: string | null;
  webhookUrl: string;
};

export function isPayPalManagedByEnv(env: PayPalEnv): boolean {
  return Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
}

export async function readPayPalConfig(
  db: Database,
  env: PayPalEnv,
): Promise<PayPalResolvedConfig> {
  if (isPayPalManagedByEnv(env)) {
    return {
      provider: "paypal",
      enabled: true,
      mode: env.PAYPAL_MODE ?? "sandbox",
      source: "environment",
      clientId: env.PAYPAL_CLIENT_ID ?? null,
      clientSecret: env.PAYPAL_CLIENT_SECRET ?? null,
      webhookId: env.PAYPAL_WEBHOOK_ID ?? null,
    };
  }
  const row = await store.read(db, env);
  if (!row) {
    return {
      provider: "paypal",
      enabled: false,
      mode: "sandbox",
      source: "none",
      clientId: null,
      clientSecret: null,
      webhookId: null,
    };
  }
  const { secrets } = row;
  const clientId = secrets.clientId ?? null;
  const clientSecret = secrets.clientSecret ?? null;
  const configured = Boolean(clientId && clientSecret);
  return {
    provider: "paypal",
    enabled: row.enabled && configured,
    mode: row.mode,
    source: configured ? "database" : "none",
    clientId,
    clientSecret,
    webhookId: configString(row.config, "webhookId"),
  };
}

export async function getPayPalPublicView(
  db: Database,
  env: PayPalEnv,
  appUrl: string,
): Promise<PayPalPublicView> {
  const paypal = await readPayPalConfig(db, env);
  return {
    enabled: paypal.enabled,
    configured: Boolean(paypal.clientId && paypal.clientSecret),
    mode: paypal.mode,
    source: paypal.source,
    clientIdLast4: paypal.clientId ? paypal.clientId.slice(-4) : null,
    webhookId: paypal.webhookId,
    webhookUrl: payoutWebhookUrl(appUrl, "paypal"),
  };
}

export async function savePayPalConfig(
  db: Database,
  env: PayPalEnv,
  input: {
    enabled: boolean;
    mode: ProviderMode;
    clientId?: string | null;
    clientSecret?: string | null;
    webhookId?: string | null;
    actorUserId: string;
  },
): Promise<void> {
  assertNotManagedByEnvironment(isPayPalManagedByEnv(env), "PayPal");
  const existing = await readPayPalConfig(db, env);
  const clientId = input.clientId?.trim() || existing.clientId;
  const clientSecret = input.clientSecret?.trim() || existing.clientSecret;
  if (input.enabled && (!clientId || !clientSecret)) {
    throw new ServiceError(
      "missing_credentials",
      "Enter PayPal Client ID and Client Secret before enabling PayPal payouts.",
      400,
    );
  }
  await store.write(db, env, {
    enabled: input.enabled && Boolean(clientId && clientSecret),
    mode: input.mode,
    config: {
      webhookId:
        input.webhookId !== undefined ? input.webhookId?.trim() || null : existing.webhookId,
    },
    // Stored only as a pair.
    secrets: clientId && clientSecret ? { clientId, clientSecret } : {},
    actorUserId: input.actorUserId,
    audit: { enabled: input.enabled, mode: input.mode },
  });
}

export async function disconnectPayPalConfig(
  db: Database,
  env: PayPalEnv,
  actorUserId: string,
): Promise<void> {
  assertNotManagedByEnvironment(isPayPalManagedByEnv(env), "PayPal");
  await store.remove(db, actorUserId);
}
