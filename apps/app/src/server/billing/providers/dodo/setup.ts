import { DODO_REQUIRED_EVENTS } from "@betterrewards/dodo";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { billingEvents } from "../../../db/schema/index";
import type { ProviderMode } from "../../../provider-config";
import { ServiceError } from "../../../services/errors";
import { type BillingConnection, billingWebhookUrl } from "../../connector";
import { listProviderWebCatalog } from "../../web/catalog";
import { buildWebBillingView, type WebBillingView } from "../../web/view";
import { latestBillingEventAt } from "../../events";
import { importDodoCatalog } from "./catalog";
import {
  createDodoClient,
  DodoApiError,
  type DodoWebhookEndpoint,
  verifyDodoApiKey,
} from "./client";
import { enteredOrSavedKey } from "../../web/credentials";
import { dodoCredentials, type DodoEnv } from "./config";

/** The webhook setup outcome shown in save's result. */
export type DodoWebhookSetup = "created" | "existing" | "manual";

export type DodoSaveResult = {
  ok: true;
  mode: ProviderMode;
  apiKeyLast4: string;
  webhook: DodoWebhookSetup;
};

export type DodoAdminDeps = {
  db: Database;
  env: DodoEnv;
  appUrl: string;
};

async function dodoEventCount(db: Database): Promise<number> {
  return db.$count(billingEvents, eq(billingEvents.provider, "dodo"));
}

/** Connection state read from stored/environment credentials without calling the provider. */
export async function dodoConnection(
  db: Database,
  env: DodoEnv | null,
): Promise<BillingConnection> {
  const events = await dodoEventCount(db);
  if (!env) {
    const state = await dodoCredentials.readState(db);
    const mode: ProviderMode = state?.mode ?? "sandbox";
    const connected = Boolean(
      state && state.enabled && state.hasSecrets && state.config.apiKeyConfigured !== false,
    );
    const keyValid = state?.config.keyValid !== false;
    const directlySeeded =
      state?.hasSecrets === true &&
      state.config.webhookEndpointId === undefined &&
      state.config.webhookConfigured === undefined;
    const webhookReady =
      state?.config.webhookConfigured === true ||
      state?.config.webhookEndpointId != null ||
      directlySeeded ||
      events > 0;
    return { connected, verified: connected && keyValid && webhookReady, mode };
  }
  const [credentials, state] = await Promise.all([
    dodoCredentials.read(db, env),
    dodoCredentials.readState(db),
  ]);
  const managed = credentials.source === "environment";
  const enabled = managed ? true : state !== null && state.enabled;
  const connected = credentials.apiKey !== null && enabled;
  const keyValid = managed ? true : state?.config.keyValid !== false;
  const webhookReady =
    credentials.webhookSecret !== null ||
    state?.config.webhookConfigured === true ||
    state?.config.webhookEndpointId != null ||
    events > 0;
  return {
    connected,
    verified:
      connected && keyValid && webhookReady && (managed || credentials.webhookSecret !== null),
    mode: credentials.mode,
  };
}

/** The shared setup page view for Dodo Payments. Never includes a secret. */
export async function dodoAdminView(input: {
  db: Database;
  env: DodoEnv;
  appUrl: string;
}): Promise<WebBillingView> {
  const [credentials, connection, catalog, lastEventAt] = await Promise.all([
    dodoCredentials.read(input.db, input.env),
    dodoConnection(input.db, input.env),
    listProviderWebCatalog(input.db, "dodo"),
    latestBillingEventAt(input.db, "dodo"),
  ]);
  return buildWebBillingView({
    webhookUrl: billingWebhookUrl(input.appUrl, "dodo"),
    credentials,
    requiredEvents: DODO_REQUIRED_EVENTS,
    catalog,
    lastEventAt,
    connected: connection.connected,
    verified: connection.verified,
  });
}

function coversRequiredEvents(
  current: readonly string[] | null | undefined,
  required: readonly string[],
): boolean {
  // Dodo sends every event when no filter is set; an explicit list must include ours.
  if (current === null || current === undefined || current.length === 0) return true;
  const set = new Set(current);
  return required.every((event) => set.has(event));
}

async function reuseEndpoint(
  client: ReturnType<typeof createDodoClient>,
  endpoint: DodoWebhookEndpoint,
  webhookUrl: string,
  requiredEvents: readonly string[],
): Promise<{ id: string; secret: string; status: "existing" | "updated" }> {
  const patch: {
    url?: string;
    disabled?: boolean;
    filter_types?: string[];
    metadata?: Record<string, string>;
  } = {};
  if (endpoint.url !== webhookUrl) patch.url = webhookUrl;
  if (endpoint.disabled === true) patch.disabled = false;
  if (!coversRequiredEvents(endpoint.filter_types, requiredEvents)) {
    patch.filter_types = [...requiredEvents];
  }
  let current = endpoint;
  if (Object.keys(patch).length > 0) {
    current = await client.updateWebhookEndpoint(endpoint.id, patch);
  }
  const secret = await client.getWebhookSecret(current.id);
  return {
    id: current.id,
    secret,
    status: Object.keys(patch).length > 0 ? "updated" : "existing",
  };
}

/**
 * Ensures Dodo delivers the handled events to this instance's webhook URL: reuses the endpoint
 * we made (moving it when the app moved, adding events) or creates one, then reads its signing
 * secret. Docs: https://docs.dodopayments.com/api-reference/webhooks/create-webhook and
 * https://docs.dodopayments.com/api-reference/webhooks/get-webhook-signing-key
 */
export async function ensureDodoWebhookEndpoint(
  client: ReturnType<typeof createDodoClient>,
  input: { existingId: string | null; webhookUrl: string; requiredEvents?: readonly string[] },
): Promise<{ id: string; secret: string; status: "created" | "existing" | "updated" }> {
  const requiredEvents = input.requiredEvents ?? DODO_REQUIRED_EVENTS;
  if (input.existingId) {
    const endpoint = await client.getWebhookEndpoint(input.existingId);
    if (endpoint) return reuseEndpoint(client, endpoint, input.webhookUrl, requiredEvents);
  }
  const endpoints = await client.listWebhookEndpoints();
  const matching = endpoints.find((endpoint) => endpoint.url === input.webhookUrl);
  if (matching) return reuseEndpoint(client, matching, input.webhookUrl, requiredEvents);
  const created = await client.createWebhookEndpoint({
    url: input.webhookUrl,
    description: "betterrewards billing",
    filter_types: [...requiredEvents],
    metadata: { created_by: "betterrewards" },
  });
  const secret = await client.getWebhookSecret(created.id);
  return { id: created.id, secret, status: "created" };
}

/**
 * Saves the API key and webhook secret: validates the key (detecting test or live mode), creates
 * or reuses the webhook endpoint through the API (or stores a manually pasted signing secret as
 * the fallback), then imports the catalog best-effort. Docs:
 * https://docs.dodopayments.com/api-reference/me/get-me,
 * https://docs.dodopayments.com/api-reference/webhooks/create-webhook
 */
export async function saveDodoConfig(
  deps: DodoAdminDeps,
  input: {
    apiKey: string;
    webhookSecret?: string | null;
    mode?: ProviderMode;
  },
  actorUserId: string,
): Promise<DodoSaveResult> {
  dodoCredentials.assertNotManagedByEnvironment(deps.env);
  const before = await dodoCredentials.read(deps.db, deps.env);
  const apiKey = enteredOrSavedKey(input.apiKey, before);
  if (apiKey.length === 0) {
    throw new ServiceError("invalid_key", "Enter a Dodo Payments API key", 400);
  }

  let account: Awaited<ReturnType<typeof verifyDodoApiKey>>;
  try {
    account = await verifyDodoApiKey({ apiKey });
  } catch (error) {
    if (error instanceof DodoApiError && (error.status === 401 || error.status === 403)) {
      throw new ServiceError("invalid_key", "Dodo Payments did not accept this API key", 400);
    }
    throw new ServiceError(
      "connection_failed",
      "Could not reach Dodo Payments to verify this API key. Try again.",
      502,
    );
  }

  const webhookUrl = billingWebhookUrl(deps.appUrl, "dodo");
  const manualSecret = input.webhookSecret?.trim() || null;
  let endpointId: string | null = before.webhookEndpointId;
  let webhookSecret: string;
  let webhook: DodoWebhookSetup;
  if (manualSecret) {
    endpointId = null;
    webhookSecret = manualSecret;
    webhook = "manual";
  } else {
    try {
      const ensured = await ensureDodoWebhookEndpoint(account.client, {
        existingId: before.webhookEndpointId,
        webhookUrl,
        requiredEvents: DODO_REQUIRED_EVENTS,
      });
      endpointId = ensured.id;
      webhookSecret = ensured.secret;
      webhook = ensured.status === "created" ? "created" : "existing";
    } catch (error) {
      if (
        before.webhookSecretSource === "database" &&
        before.webhookSecret &&
        before.mode === account.mode
      ) {
        // The key still works and the previously stored secret keeps its endpoint alive; leave
        // the manual fallback to the owner instead of losing the saved connection.
        endpointId = before.webhookEndpointId;
        webhookSecret = before.webhookSecret;
        webhook = "existing";
      } else {
        console.warn("[dodo] webhook endpoint setup failed", error);
        throw new ServiceError(
          "webhook_setup_failed",
          `Could not create a Dodo Payments webhook endpoint. Create one at ${webhookUrl} with the required events, then paste its signing secret.`,
          502,
        );
      }
    }
  }

  await dodoCredentials.save(deps.db, deps.env, {
    apiKey,
    webhookSecret,
    mode: account.mode,
    config: {
      keyValid: true,
      apiKeyConfigured: true,
      webhookConfigured: true,
      webhookEndpointId: endpointId,
      webhookUrl,
      apiKeyLast4: apiKey.slice(-4),
    },
    actorUserId,
    audit: {
      provider: "dodo",
      last4: apiKey.slice(-4),
      mode: account.mode,
      webhook,
      endpointManaged: endpointId !== null,
    },
  });

  // Best effort: products are selectable on programs right away.
  await importDodoCatalog(deps.db, account.client, actorUserId).catch(() => {});

  return { ok: true, mode: account.mode, apiKeyLast4: apiKey.slice(-4), webhook };
}

/** Tests the saved API key against Dodo Payments (read only). */
export async function testDodoConnection(input: { db: Database; env: DodoEnv }): Promise<{
  ok: true;
  businessId: string;
  businessName: string | null;
  liveMode: boolean;
  mode: ProviderMode;
}> {
  const credentials = await dodoCredentials.read(input.db, input.env);
  if (!credentials.apiKey) {
    throw new ServiceError("not_configured", "No Dodo Payments API key is configured", 400);
  }
  const client = createDodoClient({ apiKey: credentials.apiKey, mode: credentials.mode });
  try {
    const me = await client.verifyCredentials();
    return {
      ok: true,
      businessId: me.businessId,
      businessName: me.businessName,
      liveMode: me.liveMode,
      mode: me.mode,
    };
  } catch (error) {
    if (error instanceof DodoApiError && (error.status === 401 || error.status === 403)) {
      throw new ServiceError("invalid_key", "Dodo Payments did not accept the saved API key", 400);
    }
    throw new ServiceError(
      "connection_failed",
      "Could not reach Dodo Payments to test the connection.",
      502,
    );
  }
}

/** Imports the catalog with the saved key (the setup page's "Import products" button). */
export async function importDodoCatalogForDeps(
  input: { db: Database; env: DodoEnv },
  actorUserId: string,
): Promise<{ products: number; prices: number }> {
  const credentials = await dodoCredentials.read(input.db, input.env);
  if (!credentials.apiKey) {
    throw new ServiceError("not_configured", "No Dodo Payments API key is configured", 400);
  }
  const client = createDodoClient({ apiKey: credentials.apiKey, mode: credentials.mode });
  try {
    return await importDodoCatalog(input.db, client, actorUserId);
  } catch (error) {
    if (error instanceof DodoApiError) {
      throw new ServiceError(
        "catalog_import_failed",
        "Dodo Payments did not return the product catalog.",
        502,
      );
    }
    throw error;
  }
}
