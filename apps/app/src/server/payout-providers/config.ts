import {
  availablePayeeMethods,
  type EnabledPayoutProviders,
  type PayeeMethod,
} from "@betterrewards/core";
import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { type SecretList, sealSecret, unsealSecret } from "../crypto";
import type { Database } from "../db/index";
import { payoutProviderConfigs } from "../db/schema/index";
import type { Env } from "../env";
import { recordAudit } from "../services/audit";
import { ServiceError } from "../services/errors";
import type { PayPalResolvedConfig, ProviderMode, WiseResolvedConfig } from "./types";

const PROVIDER_SECRET_PURPOSE = "betterrewards:payout-providers";

export type PayoutProviderEnv = Pick<
  Env,
  | "AUTH_SECRET"
  | "PREVIOUS_AUTH_SECRET"
  | "PAYPAL_CLIENT_ID"
  | "PAYPAL_CLIENT_SECRET"
  | "PAYPAL_WEBHOOK_ID"
  | "PAYPAL_MODE"
  | "WISE_API_TOKEN"
  | "WISE_PROFILE_ID"
  | "WISE_SCA_PRIVATE_KEY"
  | "WISE_SOURCE_CURRENCY"
  | "WISE_MODE"
>;

function secretsList(
  env: Pick<PayoutProviderEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">,
): SecretList {
  return [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
}

function decryptSecrets(
  env: Pick<PayoutProviderEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">,
  encrypted: string | null | undefined,
): Record<string, string> {
  if (!encrypted) return {};
  const raw = unsealSecret(secretsList(env), PROVIDER_SECRET_PURPOSE, encrypted);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function stringField(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

export async function readPayPalConfig(
  db: Database,
  env: PayoutProviderEnv,
): Promise<PayPalResolvedConfig> {
  if (env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET) {
    return {
      provider: "paypal",
      enabled: true,
      mode: env.PAYPAL_MODE ?? "sandbox",
      source: "environment",
      clientId: env.PAYPAL_CLIENT_ID,
      clientSecret: env.PAYPAL_CLIENT_SECRET,
      webhookId: env.PAYPAL_WEBHOOK_ID ?? null,
    };
  }
  const [row] = await db
    .select()
    .from(payoutProviderConfigs)
    .where(eq(payoutProviderConfigs.provider, "paypal"));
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
  const secrets = decryptSecrets(env, row.secretsEncrypted);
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
    webhookId: stringField(row.config, "webhookId"),
  };
}

export async function readWiseConfig(
  db: Database,
  env: PayoutProviderEnv,
): Promise<WiseResolvedConfig> {
  if (env.WISE_API_TOKEN) {
    return {
      provider: "wise",
      enabled: Boolean(env.WISE_PROFILE_ID),
      mode: env.WISE_MODE ?? "sandbox",
      source: "environment",
      apiToken: env.WISE_API_TOKEN,
      profileId: env.WISE_PROFILE_ID ?? null,
      sourceCurrency: env.WISE_SOURCE_CURRENCY?.toUpperCase() ?? null,
      scaPrivateKeyPem: env.WISE_SCA_PRIVATE_KEY ?? null,
      scaPublicKeyPem: null,
    };
  }
  const [row] = await db
    .select()
    .from(payoutProviderConfigs)
    .where(eq(payoutProviderConfigs.provider, "wise"));
  if (!row) {
    return {
      provider: "wise",
      enabled: false,
      mode: "sandbox",
      source: "none",
      apiToken: null,
      profileId: null,
      sourceCurrency: null,
      scaPrivateKeyPem: null,
      scaPublicKeyPem: null,
    };
  }
  const secrets = decryptSecrets(env, row.secretsEncrypted);
  const apiToken = secrets.apiToken ?? null;
  const profileId = stringField(row.config, "profileId");
  const configured = Boolean(apiToken && profileId);
  return {
    provider: "wise",
    enabled: row.enabled && configured,
    mode: row.mode,
    source: apiToken ? "database" : "none",
    apiToken,
    profileId,
    sourceCurrency: stringField(row.config, "sourceCurrency")?.toUpperCase() ?? null,
    scaPrivateKeyPem: secrets.scaPrivateKeyPem ?? null,
    scaPublicKeyPem: stringField(row.config, "scaPublicKeyPem"),
  };
}

export async function getEnabledPayoutProviders(
  db: Database,
  env: PayoutProviderEnv,
): Promise<EnabledPayoutProviders> {
  const [paypal, wise] = await Promise.all([readPayPalConfig(db, env), readWiseConfig(db, env)]);
  return { paypal: paypal.enabled, wise: wise.enabled };
}

export async function getAvailablePayeeMethods(
  db: Database,
  env: PayoutProviderEnv,
): Promise<readonly PayeeMethod[]> {
  return availablePayeeMethods(await getEnabledPayoutProviders(db, env));
}

export type PayoutProvidersPublicView = {
  paypal: {
    enabled: boolean;
    configured: boolean;
    mode: ProviderMode;
    source: "environment" | "database" | "none";
    clientIdLast4: string | null;
    webhookId: string | null;
    webhookUrl: string;
  };
  wise: {
    enabled: boolean;
    configured: boolean;
    mode: ProviderMode;
    source: "environment" | "database" | "none";
    apiTokenLast4: string | null;
    profileId: string | null;
    sourceCurrency: string | null;
    hasScaKey: boolean;
    scaPublicKeyPem: string | null;
    webhookUrl: string;
  };
  availableMethods: readonly PayeeMethod[];
};

export async function getPayoutProvidersView(
  db: Database,
  env: PayoutProviderEnv,
  appUrl: string,
): Promise<PayoutProvidersPublicView> {
  const [paypal, wise] = await Promise.all([readPayPalConfig(db, env), readWiseConfig(db, env)]);
  const enabled = { paypal: paypal.enabled, wise: wise.enabled };
  return {
    paypal: {
      enabled: paypal.enabled,
      configured: Boolean(paypal.clientId && paypal.clientSecret),
      mode: paypal.mode,
      source: paypal.source,
      clientIdLast4: paypal.clientId ? paypal.clientId.slice(-4) : null,
      webhookId: paypal.webhookId,
      webhookUrl: new URL("/api/webhooks/paypal", appUrl).toString(),
    },
    wise: {
      enabled: wise.enabled,
      configured: Boolean(wise.apiToken && wise.profileId),
      mode: wise.mode,
      source: wise.source,
      apiTokenLast4: wise.apiToken ? wise.apiToken.slice(-4) : null,
      profileId: wise.profileId,
      sourceCurrency: wise.sourceCurrency,
      hasScaKey: Boolean(wise.scaPrivateKeyPem),
      scaPublicKeyPem: wise.scaPublicKeyPem,
      webhookUrl: new URL("/api/webhooks/wise", appUrl).toString(),
    },
    availableMethods: availablePayeeMethods(enabled),
  };
}

export async function savePayPalConfig(
  db: Database,
  env: PayoutProviderEnv,
  input: {
    enabled: boolean;
    mode: ProviderMode;
    clientId?: string | null;
    clientSecret?: string | null;
    webhookId?: string | null;
    actorUserId: string;
  },
): Promise<void> {
  if (env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET) {
    throw new ServiceError(
      "managed_by_environment",
      "PayPal credentials are managed via environment variables.",
      409,
    );
  }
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
  const secretsEncrypted =
    clientId && clientSecret
      ? sealSecret(
          env.AUTH_SECRET,
          PROVIDER_SECRET_PURPOSE,
          JSON.stringify({ clientId, clientSecret }),
        )
      : null;
  const config = {
    webhookId: input.webhookId !== undefined ? input.webhookId?.trim() || null : existing.webhookId,
  };
  await db
    .insert(payoutProviderConfigs)
    .values({
      provider: "paypal",
      enabled: input.enabled && Boolean(clientId && clientSecret),
      mode: input.mode,
      config,
      secretsEncrypted,
    })
    .onConflictDoUpdate({
      target: payoutProviderConfigs.provider,
      set: {
        enabled: input.enabled && Boolean(clientId && clientSecret),
        mode: input.mode,
        config,
        secretsEncrypted,
        updatedAt: new Date(),
      },
    });
  await recordAudit(db, {
    type: "payout_provider.updated",
    actorUserId: input.actorUserId,
    subjectType: "payout_provider",
    subjectId: "paypal",
    data: { enabled: input.enabled, mode: input.mode },
  });
}

export async function saveWiseConfig(
  db: Database,
  env: PayoutProviderEnv,
  input: {
    enabled: boolean;
    mode: ProviderMode;
    apiToken?: string | null;
    profileId?: string | null;
    sourceCurrency?: string | null;
    scaPrivateKeyPem?: string | null;
    scaPublicKeyPem?: string | null;
    actorUserId: string;
  },
): Promise<void> {
  if (env.WISE_API_TOKEN) {
    throw new ServiceError(
      "managed_by_environment",
      "Wise credentials are managed via environment variables.",
      409,
    );
  }
  const existing = await readWiseConfig(db, env);
  const apiToken = input.apiToken?.trim() || existing.apiToken;
  const profileId =
    input.profileId !== undefined ? input.profileId?.trim() || null : existing.profileId;
  const sourceCurrency =
    input.sourceCurrency !== undefined
      ? input.sourceCurrency?.trim().toUpperCase() || null
      : existing.sourceCurrency;
  const scaPrivateKeyPem =
    input.scaPrivateKeyPem !== undefined
      ? input.scaPrivateKeyPem?.trim() || null
      : existing.scaPrivateKeyPem;
  const scaPublicKeyPem =
    input.scaPublicKeyPem !== undefined
      ? input.scaPublicKeyPem?.trim() || null
      : existing.scaPublicKeyPem;

  if (input.enabled && (!apiToken || !profileId)) {
    throw new ServiceError(
      "missing_credentials",
      "Enter Wise API Token and Business Profile ID before enabling Wise payouts.",
      400,
    );
  }

  const secretsPayload: Record<string, string> = {};
  if (apiToken) secretsPayload.apiToken = apiToken;
  if (scaPrivateKeyPem) secretsPayload.scaPrivateKeyPem = scaPrivateKeyPem;
  const secretsEncrypted =
    Object.keys(secretsPayload).length > 0
      ? sealSecret(env.AUTH_SECRET, PROVIDER_SECRET_PURPOSE, JSON.stringify(secretsPayload))
      : null;

  const config = {
    profileId,
    sourceCurrency,
    scaPublicKeyPem,
  };
  await db
    .insert(payoutProviderConfigs)
    .values({
      provider: "wise",
      enabled: input.enabled && Boolean(apiToken && profileId),
      mode: input.mode,
      config,
      secretsEncrypted,
    })
    .onConflictDoUpdate({
      target: payoutProviderConfigs.provider,
      set: {
        enabled: input.enabled && Boolean(apiToken && profileId),
        mode: input.mode,
        config,
        secretsEncrypted,
        updatedAt: new Date(),
      },
    });
  await recordAudit(db, {
    type: "payout_provider.updated",
    actorUserId: input.actorUserId,
    subjectType: "payout_provider",
    subjectId: "wise",
    data: { enabled: input.enabled, mode: input.mode, hasScaKey: Boolean(scaPrivateKeyPem) },
  });
}

/** Generates a 2048-bit RSA key pair for Wise Strong Customer Authentication (SCA) and stores it. */
export async function generateAndSaveWiseScaKey(
  db: Database,
  env: PayoutProviderEnv,
  actorUserId: string,
): Promise<{ publicKeyPem: string }> {
  const existing = await readWiseConfig(db, env);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const trimmedPublicKey = publicKey.trim();
  await saveWiseConfig(db, env, {
    enabled: existing.enabled,
    mode: existing.mode,
    scaPrivateKeyPem: privateKey.trim(),
    scaPublicKeyPem: trimmedPublicKey,
    actorUserId,
  });
  return { publicKeyPem: trimmedPublicKey };
}

export async function disconnectPayoutProvider(
  db: Database,
  env: PayoutProviderEnv,
  provider: "paypal" | "wise",
  actorUserId: string,
): Promise<void> {
  if (
    (provider === "paypal" && env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET) ||
    (provider === "wise" && env.WISE_API_TOKEN)
  ) {
    throw new ServiceError(
      "managed_by_environment",
      `${provider} credentials are managed via environment variables.`,
      409,
    );
  }
  await db.delete(payoutProviderConfigs).where(eq(payoutProviderConfigs.provider, provider));
  await recordAudit(db, {
    type: "payout_provider.disconnected",
    actorUserId,
    subjectType: "payout_provider",
    subjectId: provider,
  });
}
