import { POLAR_WEBHOOK_EVENTS } from "@betterrewards/polar";
import type { ProviderMode } from "../../../provider-config";
import { ServiceError } from "../../../services/errors";
import { billingWebhookUrl } from "../../connector";
import { importWebCatalog } from "../../web/catalog";
import {
  createPolarClient,
  detectPolarMode,
  isPolarAuthError,
  type PolarClient,
  type PolarFetch,
  type PolarWebhookEndpoint,
} from "./client";
import { enteredOrSavedKey } from "../../web/credentials";
import { polarCredentials } from "./config";
import type { PolarEnv } from "./env";

export type PolarSaveInput = {
  /** Empty keeps the saved token. */
  apiKey: string;
  webhookSecret?: string | null;
  mode?: ProviderMode;
};

export type PolarSaveResult = {
  ok: true;
  mode: ProviderMode;
  webhook: "created" | "reused" | "manual";
};

type SetupDeps = {
  db: Parameters<typeof polarCredentials.read>[0];
  env: PolarEnv;
  appUrl: string;
  fetch?: PolarFetch;
};

/** Creates or reuses the endpoint for this URL and returns its signing secret. */
async function ensureWebhookEndpoint(
  client: PolarClient,
  input: { url: string; events: readonly string[]; existingEndpointId: string | null },
): Promise<{ id: string; secret: string; created: boolean }> {
  const endpoints = await client.listWebhookEndpoints();
  const endpoint: PolarWebhookEndpoint | undefined =
    (input.existingEndpointId
      ? endpoints.find((candidate) => candidate.id === input.existingEndpointId)
      : undefined) ?? endpoints.find((candidate) => candidate.url === input.url);
  if (endpoint) {
    const missingEvents = input.events.filter((event) => !(endpoint.events ?? []).includes(event));
    const needsUpdate =
      endpoint.url !== input.url ||
      missingEvents.length > 0 ||
      endpoint.enabled === false ||
      (endpoint.format !== undefined && endpoint.format !== "raw");
    let current = endpoint;
    if (needsUpdate) {
      current = await client.updateWebhookEndpoint(endpoint.id, {
        url: input.url,
        events: [...input.events],
        enabled: true,
        format: "raw",
      });
    }
    if (!current.secret) throw new Error("Polar webhook endpoint has no signing secret");
    return { id: current.id, secret: current.secret, created: false };
  }
  const created = await client.createWebhookEndpoint({
    url: input.url,
    events: input.events,
    format: "raw",
    name: "betterrewards",
  });
  if (!created.secret) throw new Error("Polar webhook endpoint has no signing secret");
  return { id: created.id, secret: created.secret, created: true };
}

/**
 * Saves the token: checks the environment that accepts it, stores both credentials encrypted,
 * creates or reuses the webhook endpoint (or accepts the signing secret of an endpoint the owner
 * made in Polar), then imports the catalog best-effort.
 */
export async function savePolarConfig(
  deps: SetupDeps,
  input: PolarSaveInput,
  actorUserId: string,
): Promise<PolarSaveResult> {
  polarCredentials.assertNotManagedByEnvironment(deps.env);
  const prior = await polarCredentials.read(deps.db, deps.env);
  const apiKey = enteredOrSavedKey(input.apiKey, prior);
  if (!apiKey) throw new ServiceError("invalid_key", "A Polar access token is required", 400);
  let mode: ProviderMode;
  try {
    mode = await detectPolarMode({
      apiKey,
      preferredMode: input.mode ?? prior.mode,
      fetch: deps.fetch,
    });
  } catch (error) {
    if (isPolarAuthError(error)) {
      throw new ServiceError("invalid_key", "Polar did not accept this access token", 400);
    }
    throw error;
  }

  const client = createPolarClient({ apiKey, mode, fetch: deps.fetch });
  const webhookUrl = billingWebhookUrl(deps.appUrl, "polar");
  const manualSecret = input.webhookSecret?.trim() || null;
  let webhookSecret: string;
  let webhookEndpointId: string | null;
  let webhook: PolarSaveResult["webhook"];

  if (manualSecret) {
    webhookSecret = manualSecret;
    webhookEndpointId = null;
    webhook = "manual";
  } else {
    try {
      const ensured = await ensureWebhookEndpoint(client, {
        url: webhookUrl,
        events: POLAR_WEBHOOK_EVENTS,
        existingEndpointId: prior.source === "database" ? prior.webhookEndpointId : null,
      });
      webhookSecret = ensured.secret;
      webhookEndpointId = ensured.id;
      webhook = ensured.created ? "created" : "reused";
    } catch (error) {
      if (isPolarAuthError(error)) {
        throw new ServiceError(
          "webhook_setup_failed",
          `Polar did not allow creating a webhook endpoint. Create one in Polar for ${webhookUrl} and paste its signing secret.`,
          502,
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[polar] webhook endpoint setup failed", message);
      throw new ServiceError(
        "webhook_setup_failed",
        `Could not create the Polar webhook endpoint. Create one in Polar for ${webhookUrl} and paste its signing secret.`,
        502,
      );
    }
  }

  await polarCredentials.save(deps.db, deps.env, {
    apiKey,
    webhookSecret,
    mode,
    config: {
      keyVerified: true,
      webhookConfigured: true,
      webhookEndpointId,
      webhookMode: webhook,
    },
    actorUserId,
    audit: { provider: "polar", webhook, mode },
  });

  // The key is already checked and saved: catalog import is best effort.
  try {
    await importWebCatalog(deps.db, "polar", await client.listCatalog());
  } catch (error) {
    console.warn("[polar] catalog import failed", error);
  }

  return { ok: true, mode, webhook };
}

/** Read-only check of the saved token against the Polar environment that accepts it. */
export async function testPolarConnection(deps: {
  db: Parameters<typeof polarCredentials.read>[0];
  env: PolarEnv;
  fetch?: PolarFetch;
}): Promise<{ ok: true; mode: ProviderMode }> {
  const credentials = await polarCredentials.read(deps.db, deps.env);
  if (!credentials.apiKey) {
    throw new ServiceError("polar_not_configured", "No Polar access token is set", 400);
  }
  let mode: ProviderMode;
  try {
    mode = await detectPolarMode({
      apiKey: credentials.apiKey,
      preferredMode: credentials.mode,
      fetch: deps.fetch,
    });
  } catch (error) {
    if (isPolarAuthError(error)) {
      throw new ServiceError("invalid_key", "Polar did not accept this access token", 400);
    }
    throw error;
  }
  return { ok: true, mode };
}
