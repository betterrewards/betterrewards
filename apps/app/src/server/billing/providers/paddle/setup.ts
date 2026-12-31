import { PADDLE_REQUIRED_EVENTS } from "@betterrewards/paddle";
import type { Database } from "../../../db/index";
import type { ProviderMode } from "../../../provider-config";
import { ServiceError } from "../../../services/errors";
import { billingWebhookUrl } from "../../connector";
import { importPaddleCatalog } from "./catalog";
import {
  createPaddleClient,
  isPaddleApiError,
  PaddleApiError,
  paddleModeFromApiKey,
  paddleSubscribedEventNames,
  type PaddleClient,
  type PaddleNotificationSetting,
} from "./client";
import { enteredOrSavedKey, modesToTry } from "../../web/credentials";
import { paddleCredentials, type PaddleConfigFlags, resolvePaddleConnection } from "./config";
import type { PaddleEnv } from "./env";

export const PADDLE_WEBHOOK_DESCRIPTION = "betterrewards billing";

export type PaddleWebhookSetup = "created" | "reused" | "manual";

export type PaddleSetupResult = {
  ok: true;
  mode: ProviderMode;
  apiKeyLast4: string;
  webhook: PaddleWebhookSetup;
  catalog: { products: number; prices: number } | null;
};

type PaddleSetupDeps = {
  db: Database;
  env: PaddleEnv;
  appUrl: string;
};

type PaddleFetchOptions = { fetch?: typeof fetch };
type PaddleSaveOptions = PaddleFetchOptions & { importCatalog?: boolean };

const AUTH_FAILURE_CODES = new Set([
  "invalid_token",
  "invalid_access_token",
  "authentication_missing",
  "authentication_malformed",
  "forbidden",
]);

function isAuthFailure(error: unknown): error is PaddleApiError {
  return (
    error instanceof PaddleApiError &&
    (error.status === 401 || error.status === 403 || AUTH_FAILURE_CODES.has(error.code))
  );
}

function ensureSettingAt(
  setting: PaddleNotificationSetting,
  webhookUrl: string,
  events: readonly string[],
): boolean {
  const subscribed = paddleSubscribedEventNames(setting);
  return (
    setting.type === "url" &&
    setting.destination === webhookUrl &&
    setting.active &&
    events.every((event) => subscribed.includes(event))
  );
}

/**
 * Creates or reuses the notification destination for this instance's webhook URL. Returns a
 * manual fallback when Paddle refuses (for example a key without notification_setting.write):
 * the API key stays saved and the owner can paste the secret of an endpoint made by hand.
 */
export async function ensurePaddleWebhookEndpoint(
  client: PaddleClient,
  input: { existingId: string | null; webhookUrl: string },
): Promise<{ status: PaddleWebhookSetup; id: string | null; secret: string | null }> {
  try {
    if (input.existingId) {
      const existing = await client.getWebhookEndpoint(input.existingId);
      if (existing) {
        if (ensureSettingAt(existing, input.webhookUrl, PADDLE_REQUIRED_EVENTS)) {
          return {
            status: "reused",
            id: existing.id,
            secret: existing.endpoint_secret_key ?? null,
          };
        }
        const updated = await client.updateWebhookEndpoint(existing.id, {
          destination: input.webhookUrl,
          description: PADDLE_WEBHOOK_DESCRIPTION,
          active: true,
          subscribedEvents: PADDLE_REQUIRED_EVENTS,
        });
        return {
          status: "reused",
          id: updated.id,
          secret: updated.endpoint_secret_key ?? existing.endpoint_secret_key ?? null,
        };
      }
    }

    try {
      const created = await client.createWebhookEndpoint({
        destination: input.webhookUrl,
        description: PADDLE_WEBHOOK_DESCRIPTION,
        subscribedEvents: PADDLE_REQUIRED_EVENTS,
      });
      return {
        status: "created",
        id: created.id,
        secret: created.endpoint_secret_key ?? null,
      };
    } catch (error) {
      if (!isPaddleApiError(error, "notification_setting_cannot_be_duplicate")) throw error;
      // Another notification destination already points at this URL: adopt it if it is ours.
      const existing = (await client.listWebhookEndpoints()).find(
        (setting) => setting.type === "url" && setting.destination === input.webhookUrl,
      );
      if (!existing) throw error;
      if (ensureSettingAt(existing, input.webhookUrl, PADDLE_REQUIRED_EVENTS)) {
        return {
          status: "reused",
          id: existing.id,
          secret: existing.endpoint_secret_key ?? null,
        };
      }
      const updated = await client.updateWebhookEndpoint(existing.id, {
        destination: input.webhookUrl,
        description: PADDLE_WEBHOOK_DESCRIPTION,
        active: true,
        subscribedEvents: PADDLE_REQUIRED_EVENTS,
      });
      return {
        status: "reused",
        id: updated.id,
        secret: updated.endpoint_secret_key ?? existing.endpoint_secret_key ?? null,
      };
    }
  } catch (error) {
    console.warn("[paddle] could not set up the webhook endpoint", error);
    return { status: "manual", id: null, secret: null };
  }
}

/** The client for a key Paddle accepts. Keys from before May 2025 do not name their environment. */
async function connectPaddle(
  apiKey: string,
  preferredMode: ProviderMode,
  options: PaddleFetchOptions,
): Promise<PaddleClient> {
  const known = paddleModeFromApiKey(apiKey);
  for (const mode of known ? [known] : modesToTry(preferredMode)) {
    const client = createPaddleClient({ apiKey, mode, fetch: options.fetch });
    try {
      await client.verifyCredentials();
      return client;
    } catch (error) {
      if (isAuthFailure(error)) continue;
      throw new ServiceError("paddle_unreachable", "Could not verify the Paddle API key", 502);
    }
  }
  throw new ServiceError("invalid_key", "Paddle did not accept this API key", 400);
}

/**
 * Validates and stores the API key, then (unless a manual signing secret was given) creates or
 * reuses the webhook endpoint and stores its `endpoint_secret_key`. Product import is best effort.
 */
export async function savePaddleConfig(
  deps: PaddleSetupDeps,
  input: { apiKey: string; webhookSecret?: string | null; mode?: ProviderMode },
  actorUserId: string,
  options: PaddleSaveOptions = {},
): Promise<PaddleSetupResult> {
  const { db, env } = deps;
  paddleCredentials.assertNotManagedByEnvironment(env, "Paddle billing");

  const [before, state] = await Promise.all([
    paddleCredentials.read(db, env),
    paddleCredentials.readState(db),
  ]);
  const apiKey = enteredOrSavedKey(input.apiKey, before);
  if (!apiKey) throw new ServiceError("invalid_key", "A Paddle API key is required", 400);
  const client = await connectPaddle(apiKey, input.mode ?? before.mode, options);
  const mode = client.mode;
  const existingConfig = (state?.config ?? {}) as PaddleConfigFlags & Record<string, unknown>;
  // A signing secret from the other environment would only hide that no webhook arrives.
  const existingSecret =
    before.webhookSecretSource === "database" && before.mode === mode ? before.webhookSecret : null;
  const existingEndpointId =
    before.webhookEndpointId ??
    (typeof existingConfig.webhookEndpointId === "string"
      ? existingConfig.webhookEndpointId
      : null);
  const now = new Date().toISOString();
  const flags = {
    hasApiKey: true,
    apiKeyLast4: apiKey.slice(-4),
    keyValid: true,
    credentialsUpdatedAt: now,
  };

  // Store the validated key before touching the webhook destination, so a key with limited
  // permissions is still saved and the owner can add a webhook endpoint by hand.
  await paddleCredentials.save(db, env, {
    apiKey,
    mode,
    config: {
      ...existingConfig,
      ...flags,
      hasWebhookSecret: existingSecret !== null,
      webhookEndpointId: existingEndpointId,
    },
    actorUserId,
    audit: { provider: "paddle", last4: apiKey.slice(-4), mode, step: "api_key" },
  });

  const manualSecret = input.webhookSecret?.trim() || null;
  const webhookUrl = billingWebhookUrl(deps.appUrl, "paddle");

  let webhook: PaddleWebhookSetup = "manual";
  let storedSecret: string | null = existingSecret;
  let storedEndpointId: string | null = existingEndpointId;

  if (manualSecret) {
    storedSecret = manualSecret;
    storedEndpointId = null;
  } else {
    const ensured = await ensurePaddleWebhookEndpoint(client, {
      existingId: existingEndpointId,
      webhookUrl,
    });
    if (ensured.status !== "manual" && ensured.id) {
      webhook = ensured.status;
      storedEndpointId = ensured.id;
      storedSecret = ensured.secret ?? existingSecret;
    } else {
      storedEndpointId = null;
    }
  }

  await paddleCredentials.save(db, env, {
    webhookSecret: storedSecret,
    mode,
    config: {
      ...existingConfig,
      ...flags,
      hasWebhookSecret: storedSecret !== null,
      webhookEndpointId: storedEndpointId,
    },
    actorUserId,
    audit: {
      provider: "paddle",
      last4: apiKey.slice(-4),
      mode,
      webhook,
      hasWebhookSecret: storedSecret !== null,
      webhookEndpointManaged: storedEndpointId !== null,
    },
  });

  let catalog: { products: number; prices: number } | null = null;
  if (options.importCatalog !== false) {
    try {
      catalog = await importPaddleCatalog(db, client);
    } catch (error) {
      console.warn("[paddle] catalog import failed after saving settings", error);
    }
  }

  return {
    ok: true,
    mode,
    apiKeyLast4: apiKey.slice(-4),
    webhook,
    catalog,
  };
}

/** Read-only check of the saved key against Paddle (GET /event-types). */
export async function testPaddleConnection(
  db: Database,
  env: PaddleEnv,
  options: PaddleFetchOptions = {},
): Promise<{ ok: true; mode: ProviderMode }> {
  const { credentials } = await resolvePaddleConnection(db, env);
  const apiKey = credentials?.apiKey ?? null;
  if (!apiKey) throw new ServiceError("not_configured", "No Paddle API key is configured", 400);
  const client = createPaddleClient({
    apiKey,
    mode: credentials?.mode ?? "sandbox",
    fetch: options.fetch,
  });
  try {
    return await client.verifyCredentials();
  } catch (error) {
    if (isAuthFailure(error)) {
      throw new ServiceError("invalid_key", "Paddle did not accept this API key", 400);
    }
    throw new ServiceError("paddle_unreachable", "Could not reach Paddle", 502);
  }
}

/** Imports Paddle's products and prices using the saved credentials. */
export async function importPaddleCatalogFromCredentials(
  db: Database,
  env: PaddleEnv,
  options: PaddleFetchOptions = {},
): Promise<{ products: number; prices: number }> {
  const credentials = await paddleCredentials.read(db, env);
  if (!credentials.apiKey) {
    throw new ServiceError("not_configured", "No Paddle API key is configured", 400);
  }
  const client = createPaddleClient({
    apiKey: credentials.apiKey,
    mode: credentials.mode,
    fetch: options.fetch,
  });
  return importPaddleCatalog(db, client);
}
