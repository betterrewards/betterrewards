import type { Database } from "../../../db/index";
import { settings } from "../../../db/schema/index";
import { PERMISSIONS, type StripeAccount } from "./account";
import {
  encryptStripeSecret,
  isPublicHttpsUrl,
  readStripeCredentials,
  RESTRICTED_KEY_PATTERN,
  type CredentialSource,
  type StripeCredentialEnv,
  type StripeCredentials,
  WEBHOOK_SECRET_PATTERN,
} from "./credentials";
import { recordAudit } from "../../../services/audit";
import { savePermissionReport } from "../../../services/catalog";
import { ServiceError } from "../../../services/errors";

// Connecting Stripe from the setup page, without touching environment variables or
// redeploying: the owner pastes a restricted key, betterrewards checks it, stores it encrypted
// and (with Webhook Endpoints: Write) creates its own webhook endpoint and keeps the secret.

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

type SettingsValues = Partial<typeof settings.$inferInsert>;

async function upsertSettings(db: Database, values: SettingsValues) {
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: settings.id, set: values });
}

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

  const before = await readStripeCredentials(db, env);
  const now = new Date();
  await upsertSettings(db, {
    stripeApiKeyEncrypted: encryptStripeSecret(env.AUTH_SECRET, apiKey),
    stripeApiKeyLast4: apiKey.slice(-4),
    stripeCredentialsUpdatedAt: now,
  });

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
      await upsertSettings(db, {
        stripeWebhookSecretEncrypted: encryptStripeSecret(env.AUTH_SECRET, ensured.secret),
        stripeWebhookEndpointId: ensured.id,
        stripeCredentialsUpdatedAt: now,
      });
    }
  }

  await savePermissionReport(
    db,
    report,
    webhook === "created" || webhook === "exists" ? { webhookVerified: true } : {},
  );
  await recordAudit(db, {
    type: "stripe.key_saved",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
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
  await upsertSettings(deps.db, {
    stripeWebhookSecretEncrypted: encryptStripeSecret(deps.env.AUTH_SECRET, secret),
    // A pasted secret belongs to an endpoint the owner manages, not one betterrewards made.
    stripeWebhookEndpointId: null,
    stripeCredentialsUpdatedAt: new Date(),
  });
  await recordAudit(deps.db, {
    type: "stripe.webhook_secret_saved",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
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
