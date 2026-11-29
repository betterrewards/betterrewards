import { randomBytes } from "node:crypto";
import {
  createGooglePlayClient,
  GooglePlayApiError,
  type GooglePlayServiceAccount,
  parseGooglePlayServiceAccountJson,
} from "@betterrewards/google-play";
import type { BillingPlatform } from "@betterrewards/protocol";
import { eq } from "drizzle-orm";
import { type SecretList, sealSecret, unsealSecret } from "../crypto";
import type { Database } from "../db/index";
import { billingProviderConfigs } from "../db/schema/index";
import type { Env } from "../env";
import { recordAudit } from "../services/audit";
import { ServiceError } from "../services/errors";
import type { BillingMode } from "./apple-config";
import { readBillingPlatforms } from "./platforms";

const BILLING_SECRET_PURPOSE = "betterrewards:billing-providers";

export type GooglePlayEnv = Pick<
  Env,
  | "AUTH_SECRET"
  | "PREVIOUS_AUTH_SECRET"
  | "GOOGLE_PLAY_PACKAGE_NAME"
  | "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"
  | "GOOGLE_PLAY_WEBHOOK_TOKEN"
  | "GOOGLE_PLAY_MODE"
>;

export type GooglePlayResolvedConfig = {
  provider: "google_play";
  enabled: boolean;
  mode: BillingMode;
  source: "environment" | "database" | "none";
  packageName: string | null;
  serviceAccount: GooglePlayServiceAccount | null;
  serviceAccountEmail: string | null;
  webhookToken: string | null;
  lastSyncedAt: string | null;
};

export type GooglePlayPublicView = {
  enabled: boolean;
  configured: boolean;
  mode: BillingMode;
  source: "environment" | "database" | "none";
  packageName: string | null;
  serviceAccountEmail: string | null;
  hasServiceAccount: boolean;
  hasWebhookToken: boolean;
  lastSyncedAt: string | null;
  reportConversionUrl: string;
  /** Full push URL including verification token when viewer is owner, else base endpoint URL. */
  webhookUrl: string;
  /** Platforms this provider is advertised as covering on betterrewards.network. */
  platforms: BillingPlatform[];
};

function secretsList(env: Pick<GooglePlayEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">): SecretList {
  return [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
}

function decryptSecrets(
  env: Pick<GooglePlayEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">,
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

function hasEnvGooglePlayConfig(env: GooglePlayEnv): boolean {
  return Boolean(
    env.GOOGLE_PLAY_PACKAGE_NAME ||
    env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON ||
    env.GOOGLE_PLAY_WEBHOOK_TOKEN,
  );
}

function tryParseServiceAccount(raw: string | null | undefined): GooglePlayServiceAccount | null {
  if (!raw) return null;
  try {
    return parseGooglePlayServiceAccountJson(raw);
  } catch {
    return null;
  }
}

export async function readGooglePlayConfig(
  db: Database,
  env: GooglePlayEnv,
): Promise<GooglePlayResolvedConfig> {
  const [row] = await db
    .select()
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.provider, "google_play"));
  const dbLastSyncedAt = row ? stringField(row.config, "lastSyncedAt") : null;

  if (hasEnvGooglePlayConfig(env)) {
    const mode: BillingMode = env.GOOGLE_PLAY_MODE ?? "sandbox";
    const packageName = env.GOOGLE_PLAY_PACKAGE_NAME ?? null;
    const serviceAccount = tryParseServiceAccount(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
    const webhookToken = env.GOOGLE_PLAY_WEBHOOK_TOKEN ?? null;
    return {
      provider: "google_play",
      // Zero-Pub/Sub default: packageName + Service Account is enough for /api/track/conversion + 12h sync.
      enabled: Boolean(packageName && serviceAccount),
      mode,
      source: "environment",
      packageName,
      serviceAccount,
      serviceAccountEmail: serviceAccount?.clientEmail ?? null,
      webhookToken,
      lastSyncedAt: dbLastSyncedAt,
    };
  }

  if (!row) {
    return {
      provider: "google_play",
      enabled: false,
      mode: "sandbox",
      source: "none",
      packageName: null,
      serviceAccount: null,
      serviceAccountEmail: null,
      webhookToken: null,
      lastSyncedAt: null,
    };
  }

  const secrets = decryptSecrets(env, row.secretsEncrypted);
  const packageName = stringField(row.config, "packageName");
  const serviceAccount = tryParseServiceAccount(secrets.serviceAccountJson);
  const webhookToken = secrets.webhookToken ?? null;
  const mode: BillingMode = row.mode === "live" ? "live" : "sandbox";

  return {
    provider: "google_play",
    enabled: row.enabled && Boolean(packageName && serviceAccount),
    mode,
    source: packageName ? "database" : "none",
    packageName,
    serviceAccount,
    serviceAccountEmail:
      serviceAccount?.clientEmail ?? stringField(row.config, "serviceAccountEmail"),
    webhookToken,
    lastSyncedAt: dbLastSyncedAt,
  };
}

export async function getGooglePlayPublicView(
  db: Database,
  env: GooglePlayEnv,
  appUrl: string,
  includeToken: boolean,
): Promise<GooglePlayPublicView> {
  const [cfg, platforms] = await Promise.all([
    readGooglePlayConfig(db, env),
    readBillingPlatforms(db, "google_play"),
  ]);
  const baseWebhookUrl = new URL("/api/webhooks/google-play", appUrl);
  if (includeToken && cfg.webhookToken) {
    baseWebhookUrl.searchParams.set("token", cfg.webhookToken);
  }
  return {
    enabled: cfg.enabled,
    configured: Boolean(cfg.packageName && cfg.serviceAccount),
    mode: cfg.mode,
    source: cfg.source,
    packageName: cfg.packageName,
    serviceAccountEmail: cfg.serviceAccountEmail,
    hasServiceAccount: Boolean(cfg.serviceAccount),
    hasWebhookToken: Boolean(cfg.webhookToken),
    lastSyncedAt: cfg.lastSyncedAt,
    reportConversionUrl: new URL("/api/track/conversion", appUrl).toString(),
    webhookUrl: baseWebhookUrl.toString(),
    platforms,
  };
}

export async function saveGooglePlayConfig(
  db: Database,
  env: GooglePlayEnv,
  input: {
    enabled: boolean;
    mode: BillingMode;
    packageName?: string | null;
    serviceAccountJson?: string | null;
    webhookToken?: string | null;
    rotateWebhookToken?: boolean;
    actorUserId: string;
  },
): Promise<void> {
  if (hasEnvGooglePlayConfig(env)) {
    throw new ServiceError(
      "managed_by_environment",
      "Google Play Billing credentials are managed via environment variables.",
      409,
    );
  }

  const existing = await readGooglePlayConfig(db, env);
  const packageName =
    input.packageName !== undefined ? input.packageName?.trim() || null : existing.packageName;

  let serviceAccount = existing.serviceAccount;
  let serviceAccountJson = existing.serviceAccount
    ? JSON.stringify({
        client_email: existing.serviceAccount.clientEmail,
        private_key: existing.serviceAccount.privateKeyPem,
        ...(existing.serviceAccount.tokenUri
          ? { token_uri: existing.serviceAccount.tokenUri }
          : {}),
      })
    : null;

  if (input.serviceAccountJson !== undefined && input.serviceAccountJson?.trim()) {
    try {
      serviceAccount = parseGooglePlayServiceAccountJson(input.serviceAccountJson.trim());
      serviceAccountJson = input.serviceAccountJson.trim();
    } catch (error) {
      throw new ServiceError(
        "invalid_service_account",
        error instanceof Error ? error.message : "Invalid Google Service Account JSON",
        400,
      );
    }
  }

  let webhookToken = existing.webhookToken;
  if (input.rotateWebhookToken) {
    webhookToken = randomBytes(24).toString("base64url");
  } else if (input.webhookToken !== undefined && input.webhookToken?.trim()) {
    webhookToken = input.webhookToken.trim();
  } else if (!webhookToken && packageName) {
    webhookToken = randomBytes(24).toString("base64url");
  }

  if (input.enabled && (!packageName || !serviceAccount)) {
    throw new ServiceError(
      "missing_credentials",
      "Enter your Android Package Name and Google Cloud Service Account JSON before enabling Google Play Billing.",
      400,
    );
  }

  const secretsPayload: Record<string, string> = {};
  if (serviceAccountJson) secretsPayload.serviceAccountJson = serviceAccountJson;
  if (webhookToken) secretsPayload.webhookToken = webhookToken;

  const secretsEncrypted =
    Object.keys(secretsPayload).length > 0
      ? sealSecret(env.AUTH_SECRET, BILLING_SECRET_PURPOSE, JSON.stringify(secretsPayload))
      : null;

  const config = {
    packageName,
    serviceAccountEmail: serviceAccount?.clientEmail ?? null,
    ...(existing.lastSyncedAt ? { lastSyncedAt: existing.lastSyncedAt } : {}),
  };

  await db
    .insert(billingProviderConfigs)
    .values({
      provider: "google_play",
      enabled: input.enabled && Boolean(packageName && serviceAccount),
      mode: input.mode,
      config,
      secretsEncrypted,
    })
    .onConflictDoUpdate({
      target: billingProviderConfigs.provider,
      set: {
        enabled: input.enabled && Boolean(packageName && serviceAccount),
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
    subjectId: "google_play",
    data: {
      enabled: input.enabled && Boolean(packageName && serviceAccount),
      mode: input.mode,
      packageName,
      hasServiceAccount: Boolean(serviceAccount),
    },
  });
}

/** Persists the latest successful Google Play reconciliation timestamp (works for both DB and env configs). */
export async function touchGooglePlayLastSyncedAt(db: Database, syncedAt: Date): Promise<void> {
  const iso = syncedAt.toISOString();
  const [existing] = await db
    .select()
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.provider, "google_play"));
  if (existing) {
    await db
      .update(billingProviderConfigs)
      .set({
        config: { ...existing.config, lastSyncedAt: iso },
        updatedAt: syncedAt,
      })
      .where(eq(billingProviderConfigs.provider, "google_play"));
    return;
  }
  await db
    .insert(billingProviderConfigs)
    .values({
      provider: "google_play",
      enabled: false,
      mode: "sandbox",
      config: { lastSyncedAt: iso },
      secretsEncrypted: null,
    })
    .onConflictDoNothing({ target: billingProviderConfigs.provider });
}

export async function disconnectGooglePlayConfig(
  db: Database,
  env: GooglePlayEnv,
  actorUserId: string,
): Promise<void> {
  if (hasEnvGooglePlayConfig(env)) {
    throw new ServiceError(
      "managed_by_environment",
      "Google Play Billing credentials are managed via environment variables.",
      409,
    );
  }
  await db.delete(billingProviderConfigs).where(eq(billingProviderConfigs.provider, "google_play"));
  await recordAudit(db, {
    type: "billing_provider.disconnected",
    actorUserId,
    subjectType: "billing_provider",
    subjectId: "google_play",
  });
}

export async function testGooglePlayConnection(
  db: Database,
  env: GooglePlayEnv,
  options: { fetch?: typeof fetch } = {},
): Promise<{ authenticated: true; packageName: string; mode: BillingMode }> {
  const cfg = await readGooglePlayConfig(db, env);
  if (!cfg.packageName || !cfg.serviceAccount) {
    throw new ServiceError(
      "google_play_not_configured",
      "Configure Android Package Name and Google Service Account JSON first.",
      400,
    );
  }
  const client = createGooglePlayClient({
    packageName: cfg.packageName,
    serviceAccount: cfg.serviceAccount,
    fetch: options.fetch,
  });
  try {
    const res = await client.verifyCredentials();
    return { authenticated: res.authenticated, packageName: res.packageName, mode: cfg.mode };
  } catch (error) {
    if (error instanceof GooglePlayApiError) {
      throw new ServiceError(
        "google_play_auth_failed",
        error.apiMessage ?? `Google Play API rejected credentials (HTTP ${error.status})`,
        400,
      );
    }
    throw error;
  }
}
