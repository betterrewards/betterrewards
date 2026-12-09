import { randomBytes } from "node:crypto";
import type { BillingPlatform } from "@betterrewards/protocol";
import type { Database } from "../../../db/index";
import type { Env } from "../../../env";
import { assertNotManagedByEnvironment, providerConfigStore } from "../../../provider-config";
import type { BillingMode } from "../apple-iap/config";
import { readBillingPlatforms } from "../../platforms";

const store = providerConfigStore("billing", "revenuecat");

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

  const row = await store.read(db, env);
  if (!row) {
    return {
      provider: "revenuecat",
      enabled: false,
      mode: "sandbox",
      source: "none",
      webhookSecret: null,
    };
  }

  const webhookSecret = row.secrets.webhookSecret ?? null;
  const mode: BillingMode = row.mode;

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
  assertNotManagedByEnvironment(hasEnvRevenueCatConfig(env), "RevenueCat webhook");

  const existing = await readRevenueCatConfig(db, env);
  let webhookSecret = existing.webhookSecret;
  if (input.rotateWebhookSecret) {
    webhookSecret = `rc_wh_${randomBytes(24).toString("base64url")}`;
  } else if (input.webhookSecret !== undefined && input.webhookSecret?.trim()) {
    webhookSecret = input.webhookSecret.trim().replace(/^Bearer\s+/i, "");
  } else if (!webhookSecret) {
    webhookSecret = `rc_wh_${randomBytes(24).toString("base64url")}`;
  }

  await store.write(db, env, {
    enabled: input.enabled,
    mode: input.mode,
    config: {},
    secrets: { webhookSecret },
    actorUserId: input.actorUserId,
    audit: { enabled: input.enabled, mode: input.mode, hasWebhookSecret: true },
  });

  return { webhookSecret };
}

export async function disconnectRevenueCatConfig(
  db: Database,
  env: RevenueCatEnv,
  actorUserId: string,
): Promise<void> {
  assertNotManagedByEnvironment(hasEnvRevenueCatConfig(env), "RevenueCat webhook");
  await store.remove(db, actorUserId);
}
