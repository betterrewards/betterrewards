import { generateKeyPairSync } from "node:crypto";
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

const store = providerConfigStore("payout", "wise");

export type WiseEnv = Pick<
  Env,
  | "AUTH_SECRET"
  | "PREVIOUS_AUTH_SECRET"
  | "WISE_API_TOKEN"
  | "WISE_PROFILE_ID"
  | "WISE_SCA_PRIVATE_KEY"
  | "WISE_SOURCE_CURRENCY"
  | "WISE_MODE"
>;

export type WiseResolvedConfig = {
  provider: "wise";
  enabled: boolean;
  mode: ProviderMode;
  source: "environment" | "database" | "none";
  apiToken: string | null;
  profileId: string | null;
  sourceCurrency: string | null;
  scaPrivateKeyPem: string | null;
  scaPublicKeyPem: string | null;
};

export type WisePublicView = {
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

export function isWiseManagedByEnv(env: WiseEnv): boolean {
  return Boolean(env.WISE_API_TOKEN);
}

export async function readWiseConfig(db: Database, env: WiseEnv): Promise<WiseResolvedConfig> {
  if (isWiseManagedByEnv(env)) {
    return {
      provider: "wise",
      enabled: Boolean(env.WISE_PROFILE_ID),
      mode: env.WISE_MODE ?? "sandbox",
      source: "environment",
      apiToken: env.WISE_API_TOKEN ?? null,
      profileId: env.WISE_PROFILE_ID ?? null,
      sourceCurrency: env.WISE_SOURCE_CURRENCY?.toUpperCase() ?? null,
      scaPrivateKeyPem: env.WISE_SCA_PRIVATE_KEY ?? null,
      scaPublicKeyPem: null,
    };
  }
  const row = await store.read(db, env);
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
  const { secrets } = row;
  const apiToken = secrets.apiToken ?? null;
  const profileId = configString(row.config, "profileId");
  const configured = Boolean(apiToken && profileId);
  return {
    provider: "wise",
    enabled: row.enabled && configured,
    mode: row.mode,
    source: apiToken ? "database" : "none",
    apiToken,
    profileId,
    sourceCurrency: configString(row.config, "sourceCurrency")?.toUpperCase() ?? null,
    scaPrivateKeyPem: secrets.scaPrivateKeyPem ?? null,
    scaPublicKeyPem: configString(row.config, "scaPublicKeyPem"),
  };
}

export async function getWisePublicView(
  db: Database,
  env: WiseEnv,
  appUrl: string,
): Promise<WisePublicView> {
  const wise = await readWiseConfig(db, env);
  return {
    enabled: wise.enabled,
    configured: Boolean(wise.apiToken && wise.profileId),
    mode: wise.mode,
    source: wise.source,
    apiTokenLast4: wise.apiToken ? wise.apiToken.slice(-4) : null,
    profileId: wise.profileId,
    sourceCurrency: wise.sourceCurrency,
    hasScaKey: Boolean(wise.scaPrivateKeyPem),
    scaPublicKeyPem: wise.scaPublicKeyPem,
    webhookUrl: payoutWebhookUrl(appUrl, "wise"),
  };
}

export async function saveWiseConfig(
  db: Database,
  env: WiseEnv,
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
  assertNotManagedByEnvironment(isWiseManagedByEnv(env), "Wise");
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

  await store.write(db, env, {
    enabled: input.enabled && Boolean(apiToken && profileId),
    mode: input.mode,
    config: { profileId, sourceCurrency, scaPublicKeyPem },
    secrets: { apiToken, scaPrivateKeyPem },
    actorUserId: input.actorUserId,
    audit: { enabled: input.enabled, mode: input.mode, hasScaKey: Boolean(scaPrivateKeyPem) },
  });
}

/** Generates a 2048-bit RSA key pair for Wise Strong Customer Authentication (SCA) and stores it. */
export async function generateAndSaveWiseScaKey(
  db: Database,
  env: WiseEnv,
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

export async function disconnectWiseConfig(
  db: Database,
  env: WiseEnv,
  actorUserId: string,
): Promise<void> {
  assertNotManagedByEnvironment(isWiseManagedByEnv(env), "Wise");
  await store.remove(db, actorUserId);
}
