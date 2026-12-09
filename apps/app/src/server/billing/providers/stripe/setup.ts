import type { Database } from "../../../db/index";
import { recordAudit } from "../../../services/audit";
import { savePermissionReport } from "./catalog";
import { ServiceError } from "../../../services/errors";
import { PERMISSIONS, type StripeAccount } from "./account";
import {
  type CredentialSource,
  isPublicHttpsUrl,
  readStripeCredentials,
  RESTRICTED_KEY_PATTERN,
  type StripeCredentialEnv,
  type StripeCredentials,
  stripeConfigStore,
  WEBHOOK_SECRET_PATTERN,
} from "./credentials";

// Connecting Stripe from the setup page, without touching environment variables or
// redeploying: the owner pastes a restricted key, betterrewards checks it, stores it encrypted
// in `billing_provider_configs` and (with Webhook Endpoints: Write) creates its own webhook
// endpoint and keeps the secret.

/** What happened to the webhook when a key was saved. */
export type WebhookSetup =
  /** Created now: nothing left to do. */
  | "created"
  /** The endpoint betterrewards made earlier is still in place. */
  | "exists"
  /** STRIPE_WEBHOOK_SECRET is set in the environment: left alone. */
  | "environment"
  /** APP_URL is not a public https address (local development): Stripe cannot reach it. */
  | "needs_public_url"
  /** The key cannot create endpoints: the owner adds one in Stripe and pastes its secret. */
  | "no_permission"
  /** An endpoint for this URL that betterrewards did not make exists: paste its secret. */
  | "conflict";

export type StripeConnectResult = {
  apiKeyLast4: string;
  livemode: boolean | null;
  webhook: WebhookSetup;
  /** Labels of required permissions the key lacks (the key still works for the rest). */
  missingPermissions: string[];
};

type SetupDeps = {
  db: Database;
  env: StripeCredentialEnv;
  webhookUrl: string;
  /** Builds the Stripe wrapper for a key (a fake in tests). */
  accountFor: (apiKey: string) => StripeAccount;
};

export async function saveStripeApiKey(
  deps: SetupDeps,
  input: { apiKey: string; actorUserId: string },
): Promise<StripeConnectResult> {
  const { db, env } = deps;
  if (env.STRIPE_API_KEY) {
    throw new ServiceError(
      "managed_by_environment",
      "STRIPE_API_KEY is set in the environment, which takes precedence. Change it there.",
      409,
    );
  }
  const apiKey = input.apiKey.trim();
  if (apiKey.startsWith("sk_")) {
    throw new ServiceError(
      "use_restricted_key",
      "This is a secret key with full access. Create a restricted key (rk_…) instead.",
      400,
    );
  }
  if (!RESTRICTED_KEY_PATTERN.test(apiKey)) {
    throw new ServiceError("invalid_key", "A restricted key starts with rk_live_ or rk_test_", 400);
  }

  const account = deps.accountFor(apiKey);
  const report = await account.checkPermissions();
  if (!report.keyValid) {
    throw new ServiceError("invalid_key", "Stripe did not accept this key", 400);
  }

  const [before, stored] = await Promise.all([
    readStripeCredentials(db, env),
    stripeConfigStore.read(db, env),
  ]);
  const now = new Date();
  let dbWebhookSecret = before.webhookSecretSource === "database" ? before.webhookSecret : null;
  let webhookEndpointId = before.webhookEndpointId;

  let webhook: WebhookSetup;
  if (env.STRIPE_WEBHOOK_SECRET) {
    webhook = "environment";
  } else if (!isPublicHttpsUrl(deps.webhookUrl)) {
    webhook = "needs_public_url";
  } else {
    const ensured = await account.ensureWebhookEndpoint({
      existingId: before.webhookEndpointId,
      haveSecret: before.webhookSecretSource === "database",
    });
    webhook = ensured.status;
    if (ensured.status === "created") {
      dbWebhookSecret = ensured.secret;
      webhookEndpointId = ensured.id;
    }
  }

  const mode = apiKey.startsWith("rk_test_") || apiKey.startsWith("sk_test_") ? "sandbox" : "live";
  await stripeConfigStore.write(db, env, {
    enabled: true,
    mode,
    config: {
      ...stored?.config,
      apiKeyLast4: apiKey.slice(-4),
      webhookEndpointId,
      credentialsUpdatedAt: now.toISOString(),
    },
    secrets: {
      apiKey,
      ...(dbWebhookSecret ? { webhookSecret: dbWebhookSecret } : {}),
    },
    actorUserId: input.actorUserId,
    audit: { last4: apiKey.slice(-4), mode, webhook },
  });

  await savePermissionReport(
    db,
    report,
    webhook === "created" || webhook === "exists" ? { webhookVerified: true } : {},
  );
  await recordAudit(db, {
    type: "stripe.key_saved",
    actorUserId: input.actorUserId,
    subjectType: "billing_provider",
    subjectId: "stripe",
    data: { last4: apiKey.slice(-4), livemode: report.livemode, webhook },
  });

  return {
    apiKeyLast4: apiKey.slice(-4),
    livemode: report.livemode,
    webhook,
    missingPermissions: PERMISSIONS.filter(
      (permission) => permission.required && !report.permissions[permission.key],
    ).map((permission) => permission.label),
  };
}

/** The manual fallback: the signing secret of an endpoint the owner created in Stripe. */
export async function saveStripeWebhookSecret(
  deps: Pick<SetupDeps, "db" | "env">,
  input: { secret: string; actorUserId: string },
): Promise<void> {
  if (deps.env.STRIPE_WEBHOOK_SECRET) {
    throw new ServiceError(
      "managed_by_environment",
      "STRIPE_WEBHOOK_SECRET is set in the environment, which takes precedence. Change it there.",
      409,
    );
  }
  const secret = input.secret.trim();
  if (!WEBHOOK_SECRET_PATTERN.test(secret)) {
    throw new ServiceError("invalid_secret", "A webhook signing secret starts with whsec_", 400);
  }
  const [before, stored] = await Promise.all([
    readStripeCredentials(deps.db, deps.env),
    stripeConfigStore.read(deps.db, deps.env),
  ]);
  const dbApiKey = before.apiKeySource === "database" ? before.apiKey : null;
  const mode =
    dbApiKey?.startsWith("rk_test_") || dbApiKey?.startsWith("sk_test_")
      ? "sandbox"
      : (stored?.mode ?? "live");
  await stripeConfigStore.write(deps.db, deps.env, {
    enabled: Boolean(dbApiKey || stored?.enabled),
    mode,
    config: {
      ...stored?.config,
      // A pasted secret belongs to an endpoint the owner manages, not one betterrewards made.
      webhookEndpointId: null,
      credentialsUpdatedAt: new Date().toISOString(),
    },
    secrets: {
      ...(dbApiKey ? { apiKey: dbApiKey } : {}),
      webhookSecret: secret,
    },
    actorUserId: input.actorUserId,
    audit: { webhookSecretSaved: true },
  });
  await recordAudit(deps.db, {
    type: "stripe.webhook_secret_saved",
    actorUserId: input.actorUserId,
    subjectType: "billing_provider",
    subjectId: "stripe",
  });
}

/** What the setup pages show about the connection. Never includes a secret. */
export type StripeConnectionView = {
  apiKeySource: CredentialSource | null;
  apiKeyLast4: string | null;
  /** Test-mode keys rehearse the whole loop without touching live money. */
  apiKeyMode: "test" | "live" | null;
  webhookSecretSource: CredentialSource | null;
  /** Saved credentials no longer decrypt (AUTH_SECRET changed): enter them again. */
  undecryptable: boolean;
  /** Stripe can reach APP_URL, so the webhook endpoint can be created automatically. */
  webhookUrlPublic: boolean;
  /** Only the owner saves credentials. */
  canEdit: boolean;
};

export function stripeConnectionView(
  appUrl: string,
  credentials: StripeCredentials,
  canEdit: boolean,
): StripeConnectionView {
  const key = credentials.apiKey ?? "";
  return {
    apiKeySource: credentials.apiKeySource,
    apiKeyLast4: credentials.apiKeyLast4,
    apiKeyMode:
      key.startsWith("rk_test_") || key.startsWith("sk_test_")
        ? "test"
        : key.startsWith("rk_live_") || key.startsWith("sk_live_")
          ? "live"
          : null,
    webhookSecretSource: credentials.webhookSecretSource,
    undecryptable: credentials.undecryptable,
    webhookUrlPublic: isPublicHttpsUrl(appUrl),
    canEdit,
  };
}
