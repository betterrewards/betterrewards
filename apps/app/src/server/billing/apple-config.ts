import {
  AppleAppStoreApiError,
  type AppleEnvironment,
  createAppleAppStoreClient,
  normalizePem,
} from "@betterrewards/apple-iap";
import { eq } from "drizzle-orm";
import { type SecretList, sealSecret, unsealSecret } from "../crypto";
import type { Database } from "../db/index";
import { billingProviderConfigs } from "../db/schema/index";
import type { Env } from "../env";
import { recordAudit } from "../services/audit";
import { ServiceError } from "../services/errors";

const BILLING_SECRET_PURPOSE = "betterrewards:billing-providers";

export type BillingMode = "sandbox" | "live";

export type AppleIapEnv = Pick<
  Env,
  | "AUTH_SECRET"
  | "PREVIOUS_AUTH_SECRET"
  | "APPLE_IAP_KEY_ID"
  | "APPLE_IAP_ISSUER_ID"
  | "APPLE_IAP_BUNDLE_ID"
  | "APPLE_IAP_PRIVATE_KEY"
  | "APPLE_IAP_MODE"
>;

export type AppleIapResolvedConfig = {
  provider: "apple_iap";
  enabled: boolean;
  mode: BillingMode;
  environment: AppleEnvironment;
  source: "environment" | "database" | "none";
  bundleId: string | null;
  keyId: string | null;
  issuerId: string | null;
  privateKeyPem: string | null;
};

export type AppleIapPublicView = {
  enabled: boolean;
  configured: boolean;
  mode: BillingMode;
  environment: AppleEnvironment;
  source: "environment" | "database" | "none";
  bundleId: string | null;
  keyId: string | null;
  issuerId: string | null;
  hasPrivateKey: boolean;
  webhookUrl: string;
};

function secretsList(env: Pick<AppleIapEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">): SecretList {
  return [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
}

function decryptSecrets(
  env: Pick<AppleIapEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">,
  encrypted: string | null | undefined,
): Record<string, string> {
  if (!encrypted) return {};
  const raw = unsealSecret(secretsList(env), BILLING_SECRET_PURPOSE, encrypted);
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

function toAppleEnvironment(mode: BillingMode): AppleEnvironment {
  return mode === "live" ? "Production" : "Sandbox";
}

function hasEnvAppleConfig(env: AppleIapEnv): boolean {
  return Boolean(
    env.APPLE_IAP_BUNDLE_ID ||
    env.APPLE_IAP_KEY_ID ||
    env.APPLE_IAP_ISSUER_ID ||
    env.APPLE_IAP_PRIVATE_KEY,
  );
}

/** Reads effective Apple App Store IAP config; environment variables take precedence over DB. */
export async function readAppleIapConfig(
  db: Database,
  env: AppleIapEnv,
): Promise<AppleIapResolvedConfig> {
  if (hasEnvAppleConfig(env)) {
    const mode: BillingMode = env.APPLE_IAP_MODE ?? "sandbox";
    const bundleId = env.APPLE_IAP_BUNDLE_ID ?? null;
    return {
      provider: "apple_iap",
      enabled: Boolean(bundleId),
      mode,
      environment: toAppleEnvironment(mode),
      source: "environment",
      bundleId,
      keyId: env.APPLE_IAP_KEY_ID ?? null,
      issuerId: env.APPLE_IAP_ISSUER_ID ?? null,
      privateKeyPem: env.APPLE_IAP_PRIVATE_KEY ? normalizePem(env.APPLE_IAP_PRIVATE_KEY) : null,
    };
  }

  const [row] = await db
    .select()
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.provider, "apple_iap"));
  if (!row) {
    return {
      provider: "apple_iap",
      enabled: false,
      mode: "sandbox",
      environment: "Sandbox",
      source: "none",
      bundleId: null,
      keyId: null,
      issuerId: null,
      privateKeyPem: null,
    };
  }

  const secrets = decryptSecrets(env, row.secretsEncrypted);
  const bundleId = stringField(row.config, "bundleId");
  const keyId = stringField(row.config, "keyId");
  const issuerId = stringField(row.config, "issuerId");
  const privateKeyPem = secrets.privateKeyPem ? normalizePem(secrets.privateKeyPem) : null;
  const mode: BillingMode = row.mode === "live" ? "live" : "sandbox";

  return {
    provider: "apple_iap",
    enabled: row.enabled && Boolean(bundleId),
    mode,
    environment: toAppleEnvironment(mode),
    source: bundleId ? "database" : "none",
    bundleId,
    keyId,
    issuerId,
    privateKeyPem,
  };
}

export async function getAppleIapPublicView(
  db: Database,
  env: AppleIapEnv,
  appUrl: string,
): Promise<AppleIapPublicView> {
  const cfg = await readAppleIapConfig(db, env);
  return {
    enabled: cfg.enabled,
    configured: Boolean(cfg.bundleId),
    mode: cfg.mode,
    environment: cfg.environment,
    source: cfg.source,
    bundleId: cfg.bundleId,
    keyId: cfg.keyId,
    issuerId: cfg.issuerId,
    hasPrivateKey: Boolean(cfg.privateKeyPem),
    webhookUrl: new URL("/api/webhooks/apple", appUrl).toString(),
  };
}

export async function saveAppleIapConfig(
  db: Database,
  env: AppleIapEnv,
  input: {
    enabled: boolean;
    mode: BillingMode;
    bundleId?: string | null;
    keyId?: string | null;
    issuerId?: string | null;
    privateKeyPem?: string | null;
    actorUserId: string;
  },
): Promise<void> {
  if (hasEnvAppleConfig(env)) {
    throw new ServiceError(
      "managed_by_environment",
      "Apple App Store IAP credentials are managed via environment variables.",
      409,
    );
  }
  const existing = await readAppleIapConfig(db, env);
  const bundleId =
    input.bundleId !== undefined ? input.bundleId?.trim() || null : existing.bundleId;
  const keyId = input.keyId !== undefined ? input.keyId?.trim() || null : existing.keyId;
  const issuerId =
    input.issuerId !== undefined ? input.issuerId?.trim() || null : existing.issuerId;
  const privateKeyPem =
    input.privateKeyPem !== undefined
      ? input.privateKeyPem?.trim()
        ? normalizePem(input.privateKeyPem)
        : null
      : existing.privateKeyPem;

  if (input.enabled && !bundleId) {
    throw new ServiceError(
      "missing_bundle_id",
      "Enter your iOS App Bundle ID before enabling Apple App Store IAP.",
      400,
    );
  }

  const secretsEncrypted = privateKeyPem
    ? sealSecret(env.AUTH_SECRET, BILLING_SECRET_PURPOSE, JSON.stringify({ privateKeyPem }))
    : null;
  const config = { bundleId, keyId, issuerId };

  await db
    .insert(billingProviderConfigs)
    .values({
      provider: "apple_iap",
      enabled: input.enabled && Boolean(bundleId),
      mode: input.mode,
      config,
      secretsEncrypted,
    })
    .onConflictDoUpdate({
      target: billingProviderConfigs.provider,
      set: {
        enabled: input.enabled && Boolean(bundleId),
        mode: input.mode,
        config,
        secretsEncrypted,
        updatedAt: new Date(),
      },
    });

  await recordAudit(db, {
    type: "billing_provider.updated",
    actorUserId: input.actorUserId,
    subjectType: "billing_provider",
    subjectId: "apple_iap",
    data: {
      enabled: input.enabled && Boolean(bundleId),
      mode: input.mode,
      bundleId,
      hasApiKey: Boolean(keyId && issuerId && privateKeyPem),
    },
  });
}

export async function disconnectAppleIapConfig(
  db: Database,
  env: AppleIapEnv,
  actorUserId: string,
): Promise<void> {
  if (hasEnvAppleConfig(env)) {
    throw new ServiceError(
      "managed_by_environment",
      "Apple App Store IAP credentials are managed via environment variables.",
      409,
    );
  }
  await db.delete(billingProviderConfigs).where(eq(billingProviderConfigs.provider, "apple_iap"));
  await recordAudit(db, {
    type: "billing_provider.disconnected",
    actorUserId,
    subjectType: "billing_provider",
    subjectId: "apple_iap",
  });
}

export type AppleConnectionTestResult = {
  authenticated: boolean;
  environment: AppleEnvironment;
  bundleId: string;
  testNotificationToken: string | null;
  testNotificationError: string | null;
};

/**
 * Verifies the configured Apple In-App Purchase API key (.p8) against Apple's App Store Server
 * API and optionally triggers a signed TEST notification to the configured Server URL.
 */
export async function testAppleIapConnection(
  db: Database,
  env: AppleIapEnv,
  options: { sendTestNotification?: boolean; fetch?: typeof fetch } = {},
): Promise<AppleConnectionTestResult> {
  const cfg = await readAppleIapConfig(db, env);
  if (!cfg.bundleId || !cfg.keyId || !cfg.issuerId || !cfg.privateKeyPem) {
    throw new ServiceError(
      "apple_api_not_configured",
      "Configure Bundle ID, Key ID, Issuer ID, and .p8 Private Key to test Apple API connectivity.",
      400,
    );
  }
  const client = createAppleAppStoreClient({
    bundleId: cfg.bundleId,
    keyId: cfg.keyId,
    issuerId: cfg.issuerId,
    privateKeyPem: cfg.privateKeyPem,
    environment: cfg.environment,
    fetch: options.fetch,
  });

  try {
    await client.verifyCredentials();
  } catch (error) {
    if (error instanceof AppleAppStoreApiError) {
      throw new ServiceError(
        "apple_auth_failed",
        error.errorMessage ?? `Apple App Store API rejected credentials (HTTP ${error.status})`,
        400,
      );
    }
    throw error;
  }

  let testNotificationToken: string | null = null;
  let testNotificationError: string | null = null;
  if (options.sendTestNotification) {
    try {
      const res = await client.requestTestNotification();
      testNotificationToken = res.testNotificationToken;
    } catch (error) {
      testNotificationError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    authenticated: true,
    environment: cfg.environment,
    bundleId: cfg.bundleId,
    testNotificationToken,
    testNotificationError,
  };
}
