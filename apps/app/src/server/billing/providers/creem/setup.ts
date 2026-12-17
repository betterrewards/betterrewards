import { CREEM_REQUIRED_EVENTS } from "@betterrewards/creem";
import type { Database } from "../../../db/index";
import { billingWebhookUrl } from "../../connector";
import { providerConfigStore } from "../../../provider-config";
import { ServiceError } from "../../../services/errors";
import { isPublicHttpsUrl } from "../../../url-safety";
import { importCreemCatalog } from "./catalog";
import { createCreemClient, creemModeFromKey, type CreemClient, type CreemMode } from "./client";
import { creemCredentials, creemEffectiveMode } from "./config";
import type { CreemEnv } from "./env";

/** What happened to the Creem webhook when the API key was saved. */
export type CreemWebhookSetup =
  /** A new endpoint was created through the API and its secret stored. */
  | "created"
  /** An endpoint for this URL already existed; its secret is stored. */
  | "exists"
  /** The owner pasted the signing secret of an endpoint they manage. */
  | "manual"
  /** CREEM_WEBHOOK_SECRET is set in the environment: left alone. */
  | "environment"
  /** APP_URL is not a public https address: create the endpoint by hand and paste its secret. */
  | "needs_public_url"
  /** The key or endpoint API could not manage the endpoint; paste the secret by hand. */
  | "failed";

export type CreemConnectResult = {
  ok: true;
  mode: CreemMode;
  webhook: CreemWebhookSetup;
};

type SetupDeps = {
  db: Database;
  env: CreemEnv;
  appUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
};

function hasRequiredEvents(events: readonly string[] | undefined): boolean {
  if (!events || events.length === 0) return true; // empty = every event
  return CREEM_REQUIRED_EVENTS.every((event) => events.includes(event));
}

/**
 * Creates or reuses the Creem webhook endpoint for `webhookUrl` and returns its signing secret.
 * The signing secret is returned on create; an existing endpoint's secret is fetched with
 * `GET /v1/webhooks/{id}/secret`, so a key saved again keeps working.
 */
export async function ensureCreemWebhookEndpoint(
  client: Pick<
    CreemClient,
    "listWebhooks" | "createWebhook" | "updateWebhook" | "getWebhookSecret"
  >,
  input: { existingId: string | null; webhookUrl: string; storedSecret: string | null },
): Promise<{ status: "created" | "exists"; id: string; secret: string }> {
  const endpoints = await client.listWebhooks();
  const existing =
    (input.existingId ? endpoints.find((endpoint) => endpoint.id === input.existingId) : null) ??
    endpoints.find((endpoint) => endpoint.url === input.webhookUrl) ??
    null;

  if (existing) {
    const needsUpdate =
      existing.url !== input.webhookUrl ||
      existing.status === "disabled" ||
      !hasRequiredEvents(existing.events);
    if (needsUpdate) {
      await client.updateWebhook(existing.id, {
        url: input.webhookUrl,
        events: [...CREEM_REQUIRED_EVENTS],
        status: "enabled",
      });
    }
    const secret = (await client.getWebhookSecret(existing.id)) ?? input.storedSecret;
    if (!secret) throw new Error("Creem webhook endpoint has no readable signing secret");
    return { status: "exists", id: existing.id, secret };
  }

  const created = await client.createWebhook({
    url: input.webhookUrl,
    events: [...CREEM_REQUIRED_EVENTS],
    name: "betterrewards",
  });
  const secret = created.secret ?? (await client.getWebhookSecret(created.id));
  if (!secret) throw new Error("Creem did not return a signing secret for the new endpoint");
  return { status: "created", id: created.id, secret };
}

/**
 * Saves Creem's API key (validated against the API first), stores it encrypted, creates or
 * reuses the webhook endpoint and best-effort imports the catalog. A manual signing secret (or
 * an endpoint API failure) falls back to the owner pasting the secret from Creem's dashboard.
 */
export async function saveCreemConfig(
  deps: SetupDeps,
  input: { apiKey: string; webhookSecret?: string | null; mode?: CreemMode },
  actorUserId: string,
): Promise<CreemConnectResult> {
  const { db, env } = deps;
  creemCredentials.assertNotManagedByEnvironment(env, "Creem billing");

  const apiKey = input.apiKey.trim();
  const detectedMode = creemModeFromKey(apiKey);
  if (!detectedMode && !apiKey.startsWith("creem_")) {
    throw new ServiceError(
      "invalid_key",
      "A Creem API key starts with creem_test_ (sandbox) or creem_live_ (live)",
      400,
    );
  }
  const mode: CreemMode = detectedMode ?? input.mode ?? "sandbox";
  const manualSecret = input.webhookSecret?.trim() || null;
  const before = await creemCredentials.read(db, env);
  const storedSecret = before.webhookSecretSource === "database" ? before.webhookSecret : null;
  const webhookUrl = billingWebhookUrl(deps.appUrl, "creem");

  // Keys without the documented prefix are kept for manual verification (Test connection),
  // without guessing which API environment they belong to.
  if (!detectedMode) {
    await creemCredentials.save(db, env, {
      apiKey,
      webhookSecret: manualSecret,
      mode,
      config: {
        webhookEndpointId: manualSecret ? null : before.webhookEndpointId,
        keyValid: false,
        webhookConfigured: Boolean(manualSecret ?? storedSecret),
      },
      actorUserId,
      audit: { provider: "creem", webhook: manualSecret ? "manual" : "failed", mode },
    });
    return { ok: true, mode, webhook: manualSecret ? "manual" : "failed" };
  }

  const client = createCreemClient({
    apiKey,
    mode,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  const valid = await client.verifyCredentials().catch((error: unknown) => {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError("provider_unreachable", "Could not reach Creem to check the key", 502);
  });
  if (!valid) {
    throw new ServiceError("invalid_key", "Creem did not accept this API key", 400);
  }

  let webhook: CreemWebhookSetup;
  let webhookSecret: string | null = manualSecret ?? storedSecret;
  let webhookEndpointId: string | null = before.webhookEndpointId;

  if (env.CREEM_WEBHOOK_SECRET) {
    webhook = "environment";
  } else if (manualSecret) {
    webhook = "manual";
    webhookEndpointId = null;
  } else if (!isPublicHttpsUrl(webhookUrl)) {
    webhook = "needs_public_url";
  } else {
    try {
      const ensured = await ensureCreemWebhookEndpoint(client, {
        existingId: before.webhookEndpointId,
        webhookUrl,
        storedSecret,
      });
      webhook = ensured.status;
      webhookSecret = ensured.secret;
      webhookEndpointId = ensured.id;
    } catch {
      // Fall back to the owner pasting the signing secret from Creem's dashboard.
      webhook = "failed";
      if (!webhookSecret) webhookEndpointId = null;
    }
  }

  const dbWebhookSecret = env.CREEM_WEBHOOK_SECRET ? storedSecret : webhookSecret;
  await creemCredentials.save(db, env, {
    apiKey,
    ...(env.CREEM_WEBHOOK_SECRET ? {} : { webhookSecret: dbWebhookSecret }),
    mode,
    config: {
      webhookEndpointId,
      keyValid: true,
      webhookConfigured: Boolean(dbWebhookSecret),
    },
    actorUserId,
    audit: { provider: "creem", webhook, mode },
  });

  // Best effort: programs can select Creem products right away.
  try {
    await importCreemCatalog(db, client);
  } catch {
    // The owner can import the catalog from the setup page later.
  }

  return { ok: true, mode, webhook };
}

/** Read-only key check against Creem; records the proof on a database-saved key. */
export async function testCreemConnection(
  deps: Pick<SetupDeps, "db" | "env" | "fetch">,
): Promise<{ ok: true; mode: CreemMode }> {
  const credentials = await creemCredentials.read(deps.db, deps.env);
  if (!credentials.apiKey) {
    // The shared skeleton contract: an unconfigured provider reports not_implemented.
    throw new ServiceError("not_implemented", "Connect Creem before testing the connection", 501);
  }
  const mode = creemEffectiveMode(credentials);
  const client = createCreemClient({
    apiKey: credentials.apiKey,
    mode,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  const valid = await client.verifyCredentials().catch((error: unknown) => {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError("provider_unreachable", "Could not reach Creem to check the key", 502);
  });
  if (!valid) {
    throw new ServiceError("invalid_key", "Creem did not accept this API key", 400);
  }
  if (credentials.apiKeySource === "database") {
    await providerConfigStore("billing", "creem").patchConfig(
      deps.db,
      { keyValid: true, webhookConfigured: Boolean(credentials.webhookSecret) },
      new Date(),
    );
  }
  return { ok: true, mode };
}

/** Removes stored credentials and, best effort, deletes the endpoint the integration created. */
export async function disconnectCreemConfig(
  deps: Pick<SetupDeps, "db" | "env" | "fetch">,
  actorUserId: string,
): Promise<void> {
  creemCredentials.assertNotManagedByEnvironment(deps.env, "Creem billing");
  const credentials = await creemCredentials.read(deps.db, deps.env);
  if (credentials.apiKey && credentials.webhookEndpointId) {
    const client = createCreemClient({
      apiKey: credentials.apiKey,
      mode: creemEffectiveMode(credentials),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
    await client.deleteWebhook(credentials.webhookEndpointId).catch(() => {});
  }
  await creemCredentials.remove(deps.db, deps.env, actorUserId);
}
