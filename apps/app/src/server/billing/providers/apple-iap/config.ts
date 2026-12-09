import {
  AppleAppStoreApiError,
  type AppleEnvironment,
  AppStoreConnectApiError,
  createAppleAppStoreClient,
  createAppStoreConnectClient,
  normalizePem,
} from "@betterrewards/apple-iap";
import type { BillingPlatform } from "@betterrewards/protocol";
import type { Database } from "../../../db/index";
import type { Env } from "../../../env";
import {
  assertNotManagedByEnvironment,
  configString,
  type ProviderMode,
  providerConfigStore,
} from "../../../provider-config";
import { ServiceError } from "../../../services/errors";
import { readBillingPlatforms } from "../../platforms";

// The App Store connection: the app's bundle id and one App Store Connect API Team key (App
// Manager role). The key signs App Store Server API requests (verify purchases, notification
// history) and App Store Connect API requests (subscriptions, introductory offers, the
// notification URL).

const store = providerConfigStore("billing", "apple_iap");

export type BillingMode = ProviderMode;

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

/** An App Store Connect API Team key. */
export type AppStoreConnectKey = {
  keyId: string;
  issuerId: string;
  privateKeyPem: string;
};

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
  /** The complete key, or null while a part is missing. */
  key: AppStoreConnectKey | null;
  lastSyncedAt: string | null;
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
  lastSyncedAt: string | null;
  reportConversionUrl: string;
  webhookUrl: string;
  /** Platforms this provider is advertised as covering on betterrewards.network. */
  platforms: BillingPlatform[];
};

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

function completeKey(
  keyId: string | null,
  issuerId: string | null,
  privateKeyPem: string | null,
): AppStoreConnectKey | null {
  return keyId && issuerId && privateKeyPem ? { keyId, issuerId, privateKeyPem } : null;
}

/** Reads effective Apple App Store config; environment variables take precedence over DB. */
export async function readAppleIapConfig(
  db: Database,
  env: AppleIapEnv,
): Promise<AppleIapResolvedConfig> {
  const row = await store.read(db, env);
  const dbLastSyncedAt = row ? configString(row.config, "lastSyncedAt") : null;

  if (hasEnvAppleConfig(env)) {
    const mode: BillingMode = env.APPLE_IAP_MODE ?? "sandbox";
    const bundleId = env.APPLE_IAP_BUNDLE_ID ?? null;
    const keyId = env.APPLE_IAP_KEY_ID ?? null;
    const issuerId = env.APPLE_IAP_ISSUER_ID ?? null;
    const privateKeyPem = env.APPLE_IAP_PRIVATE_KEY
      ? normalizePem(env.APPLE_IAP_PRIVATE_KEY)
      : null;
    const key = completeKey(keyId, issuerId, privateKeyPem);
    return {
      provider: "apple_iap",
      enabled: Boolean(bundleId && key),
      mode,
      environment: toAppleEnvironment(mode),
      source: "environment",
      bundleId,
      keyId,
      issuerId,
      privateKeyPem,
      key,
      lastSyncedAt: dbLastSyncedAt,
    };
  }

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
      key: null,
      lastSyncedAt: null,
    };
  }

  const secrets = row.secrets;
  const bundleId = configString(row.config, "bundleId");
  const keyId = configString(row.config, "keyId");
  const issuerId = configString(row.config, "issuerId");
  const privateKeyPem = secrets.privateKeyPem ? normalizePem(secrets.privateKeyPem) : null;
  const mode = row.mode;
  const key = completeKey(keyId, issuerId, privateKeyPem);

  return {
    provider: "apple_iap",
    enabled: row.enabled && Boolean(bundleId && key),
    mode,
    environment: toAppleEnvironment(mode),
    source: bundleId ? "database" : "none",
    bundleId,
    keyId,
    issuerId,
    privateKeyPem,
    key,
    lastSyncedAt: dbLastSyncedAt,
  };
}

export async function getAppleIapPublicView(
  db: Database,
  env: AppleIapEnv,
  appUrl: string,
): Promise<AppleIapPublicView> {
  const [cfg, platforms] = await Promise.all([
    readAppleIapConfig(db, env),
    readBillingPlatforms(db, "apple_iap"),
  ]);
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
    lastSyncedAt: cfg.lastSyncedAt,
    reportConversionUrl: new URL("/api/track/conversion", appUrl).toString(),
    webhookUrl: new URL("/api/webhooks/apple", appUrl).toString(),
    platforms,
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
  assertNotManagedByEnvironment(hasEnvAppleConfig(env), "Apple App Store");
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
  const complete = Boolean(bundleId && keyId && issuerId && privateKeyPem);

  if (input.enabled && !complete) {
    throw new ServiceError(
      "missing_apple_credentials",
      "Enter the Bundle ID, the Issuer ID and the App Store Connect API key (Key ID and .p8) before enabling the App Store.",
      400,
    );
  }

  const config = {
    bundleId,
    keyId,
    issuerId,
    ...(existing.lastSyncedAt ? { lastSyncedAt: existing.lastSyncedAt } : {}),
  };
  await store.write(db, env, {
    enabled: input.enabled && complete,
    mode: input.mode,
    config,
    secrets: { privateKeyPem },
    actorUserId: input.actorUserId,
    audit: {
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
  assertNotManagedByEnvironment(hasEnvAppleConfig(env), "Apple App Store");
  await store.remove(db, actorUserId);
}

/** Persists the latest successful Notification History sync timestamp (works for both DB and env configs). */
export async function touchAppleLastSyncedAt(db: Database, syncedAt: Date): Promise<void> {
  await store.patchConfig(db, { lastSyncedAt: syncedAt.toISOString() }, syncedAt);
}

export type AppleConnectionTestResult = {
  authenticated: boolean;
  environment: AppleEnvironment;
  bundleId: string;
};

/**
 * Verifies the App Store Connect API key with both APIs it is used for: the App Store Server API
 * (purchases) and the App Store Connect API (the app, its subscriptions and offers).
 */
export async function testAppleIapConnection(
  db: Database,
  env: AppleIapEnv,
  options: { fetch?: typeof fetch } = {},
): Promise<AppleConnectionTestResult> {
  const cfg = await readAppleIapConfig(db, env);
  if (!cfg.bundleId || !cfg.key) {
    throw new ServiceError(
      "apple_api_not_configured",
      "Configure the Bundle ID, the Issuer ID and the App Store Connect API key to test it.",
      400,
    );
  }

  const connect = createAppStoreConnectClient({ ...cfg.key, fetch: options.fetch });
  const appId = await connect.findAppId(cfg.bundleId).catch((error: unknown) => {
    throw new ServiceError(
      "apple_auth_failed",
      error instanceof AppStoreConnectApiError && error.status === 401
        ? "App Store Connect rejected the key: check its Key ID and the Issuer ID, and that it is an App Store Connect API Team key (AuthKey_…p8), not an In-App Purchase key."
        : `App Store Connect API: ${error instanceof Error ? error.message : String(error)}`,
      400,
    );
  });
  if (!appId) {
    throw new ServiceError(
      "apple_app_not_found",
      `The key sees no app with bundle id ${cfg.bundleId}`,
      400,
    );
  }

  const server = createAppleAppStoreClient({
    bundleId: cfg.bundleId,
    ...cfg.key,
    environment: cfg.environment,
    fetch: options.fetch,
  });
  try {
    await server.verifyCredentials();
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

  return {
    authenticated: true,
    environment: cfg.environment,
    bundleId: cfg.bundleId,
  };
}
