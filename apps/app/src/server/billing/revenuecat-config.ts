import { randomBytes } from "node:crypto";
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

export type RevenueCatEnv = Pick<
  Env,
  "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET" | "REVENUECAT_WEBHOOK_SECRET" | "REVENUECAT_MODE"
>;

export type RevenueCatResolvedConfig = {
  provider: "revenuecat";
  enabled: boolean;
  mode: BillingMode;
  source: "environment" | "database" | "none";
  webhookSecret: string | null;
};

export type RevenueCatPublicView = {
  enabled: boolean;
  configured: boolean;
  mode: BillingMode;
  source: "environment" | "database" | "none";
  hasWebhookSecret: boolean;
  /** Authorization header value (`Bearer <secret>`) shown only to instance owners. */
  authorizationHeader: string | null;
  webhookUrl: string;
  /** Platforms this provider is advertised as covering on betterrewards.network. */
  platforms: BillingPlatform[];
};

function secretsList(env: Pick<RevenueCatEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">): SecretList {
  return [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
}

function decryptSecrets(
  env: Pick<RevenueCatEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">,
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

function hasEnvRevenueCatConfig(env: RevenueCatEnv): boolean {
  return Boolean(env.REVENUECAT_WEBHOOK_SECRET);
}

export async function readRevenueCatConfig(
  db: Database,
  env: RevenueCatEnv,
): Promise<RevenueCatResolvedConfig> {
  if (hasEnvRevenueCatConfig(env)) {
    const mode: BillingMode = env.REVENUECAT_MODE ?? "sandbox";
    const webhookSecret = env.REVENUECAT_WEBHOOK_SECRET ?? null;
    return {
      provider: "revenuecat",
      enabled: Boolean(webhookSecret),
      mode,
      source: "environment",
      webhookSecret,
    };
  }

  const [row] = await db
    .select()
    .from(billingProviderConfigs)
    .where(eq(billingProviderConfigs.provider, "revenuecat"));
  if (!row) {
    return {
      provider: "revenuecat",
      enabled: false,
      mode: "sandbox",
      source: "none",
      webhookSecret: null,
    };
  }

  const secrets = decryptSecrets(env, row.secretsEncrypted);
  const webhookSecret = secrets.webhookSecret ?? null;
  const mode: BillingMode = row.mode === "live" ? "live" : "sandbox";

  return {
    provider: "revenuecat",
    enabled: row.enabled && Boolean(webhookSecret),
    mode,
    source: webhookSecret ? "database" : "none",
    webhookSecret,
  };
}

export async function getRevenueCatPublicView(
  db: Database,
  env: RevenueCatEnv,
  appUrl: string,
  includeSecret: boolean,
): Promise<RevenueCatPublicView> {
  const [cfg, platforms] = await Promise.all([
    readRevenueCatConfig(db, env),
    readBillingPlatforms(db, "revenuecat"),
  ]);
  const webhookUrl = new URL("/api/webhooks/revenuecat", appUrl).toString();
  return {
    enabled: cfg.enabled,
    configured: Boolean(cfg.webhookSecret),
    mode: cfg.mode,
    source: cfg.source,
    hasWebhookSecret: Boolean(cfg.webhookSecret),
    authorizationHeader: includeSecret && cfg.webhookSecret ? `Bearer ${cfg.webhookSecret}` : null,
    webhookUrl,
    platforms,
  };
}

export async function saveRevenueCatConfig(
  db: Database,
  env: RevenueCatEnv,
  input: {
    enabled: boolean;
    mode: BillingMode;
    webhookSecret?: string | null;
    rotateWebhookSecret?: boolean;
    actorUserId: string;
  },
): Promise<{ webhookSecret: string }> {
  if (hasEnvRevenueCatConfig(env)) {
    throw new ServiceError(
      "managed_by_environment",
      "RevenueCat webhook credentials are managed via environment variables.",
      409,
    );
  }

  const existing = await readRevenueCatConfig(db, env);
  let webhookSecret = existing.webhookSecret;
  if (input.rotateWebhookSecret) {
    webhookSecret = `rc_wh_${randomBytes(24).toString("base64url")}`;
  } else if (input.webhookSecret !== undefined && input.webhookSecret?.trim()) {
    webhookSecret = input.webhookSecret.trim().replace(/^Bearer\s+/i, "");
  } else if (!webhookSecret) {
    webhookSecret = `rc_wh_${randomBytes(24).toString("base64url")}`;
  }

  const secretsEncrypted = sealSecret(
    env.AUTH_SECRET,
    BILLING_SECRET_PURPOSE,
    JSON.stringify({ webhookSecret }),
  );

  await db
    .insert(billingProviderConfigs)
    .values({
      provider: "revenuecat",
      enabled: input.enabled,
      mode: input.mode,
      config: {},
      secretsEncrypted,
    })
    .onConflictDoUpdate({
      target: billingProviderConfigs.provider,
      set: {
        enabled: input.enabled,
        mode: input.mode,
        secretsEncrypted,
        updatedAt: new Date(),
      },
    });

  await recordAudit(db, {
    type: "billing_provider.updated",
    actorUserId: input.actorUserId,
    subjectType: "billing_provider",
    subjectId: "revenuecat",
    data: {
      enabled: input.enabled,
      mode: input.mode,
      hasWebhookSecret: true,
    },
  });

  return { webhookSecret };
}

export async function disconnectRevenueCatConfig(
  db: Database,
  env: RevenueCatEnv,
  actorUserId: string,
): Promise<void> {
  if (hasEnvRevenueCatConfig(env)) {
    throw new ServiceError(
      "managed_by_environment",
      "RevenueCat webhook credentials are managed via environment variables.",
      409,
    );
  }
  await db.delete(billingProviderConfigs).where(eq(billingProviderConfigs.provider, "revenuecat"));
  await recordAudit(db, {
    type: "billing_provider.disconnected",
    actorUserId,
    subjectType: "billing_provider",
    subjectId: "revenuecat",
  });
}
