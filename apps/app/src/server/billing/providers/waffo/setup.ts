import { importRsaKey, WAFFO_REQUIRED_EVENTS } from "@betterrewards/waffo";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { billingEvents } from "../../../db/schema/index";
import { providerConfigStore, type ProviderMode } from "../../../provider-config";
import { ServiceError } from "../../../services/errors";
import { isPublicHttpsUrl } from "../../../url-safety";
import { type BillingConnection, billingWebhookUrl } from "../../connector";
import { latestBillingEventAt } from "../../events";
import { listProviderWebCatalog } from "../../web/catalog";
import { enteredOrSavedKey } from "../../web/credentials";
import { buildWebBillingView, type WebBillingView } from "../../web/view";
import { importWaffoCatalog } from "./catalog";
import { createWaffoClient, WaffoApiError, type WaffoClient } from "./client";
import { readWaffoCredentials, waffoClientFor, waffoCredentials } from "./config";
import type { WaffoEnv } from "./env";

/** What happened to the webhook when the key was saved. */
export type WaffoWebhookSetup =
  | "created"
  | "exists"
  /** APP_URL is not a public https address: nothing Waffo could deliver to. */
  | "needs_public_url"
  /** The key may not manage webhooks, or the store has its maximum of 20. */
  | "failed";

type SetupDeps = { db: Database; env: WaffoEnv; appUrl: string; fetch?: typeof fetch };

/** The setup page's view: the shared one, with the account the key belongs to. */
export type WaffoBillingView = WebBillingView & {
  account: { merchantId: string | null; storeId: string | null };
};

const NOT_CONFIGURED = () =>
  new ServiceError("not_configured", "Waffo Pancake is not connected", 400);

export async function waffoConnection(
  db: Database,
  env: WaffoEnv | null,
): Promise<BillingConnection> {
  const state = await waffoCredentials.readState(db);
  const events = await db.$count(billingEvents, eq(billingEvents.provider, "waffo"));
  const receives = typeof state?.config.webhookEndpointId === "string" || events > 0;
  if (!env) {
    const connected = Boolean(state?.enabled && state.hasSecrets && state.config.keyValid === true);
    return { connected, verified: connected && receives, mode: state?.mode ?? "sandbox" };
  }
  const credentials = await readWaffoCredentials(db, env);
  const managed = credentials.source === "environment";
  const connected =
    waffoClientFor(credentials) !== null && credentials.keyValid && (managed || !!state?.enabled);
  return { connected, verified: connected && (managed || receives), mode: credentials.mode };
}

export async function waffoAdminView(deps: SetupDeps): Promise<WaffoBillingView> {
  const [credentials, connection, catalog, lastEventAt] = await Promise.all([
    readWaffoCredentials(deps.db, deps.env),
    waffoConnection(deps.db, deps.env),
    listProviderWebCatalog(deps.db, "waffo"),
    latestBillingEventAt(deps.db, "waffo"),
  ]);
  return {
    ...buildWebBillingView({
      webhookUrl: billingWebhookUrl(deps.appUrl, "waffo"),
      credentials,
      requiredEvents: WAFFO_REQUIRED_EVENTS,
      catalog,
      lastEventAt,
      ...connection,
    }),
    account: { merchantId: credentials.merchantId, storeId: credentials.storeId },
  };
}

/** Creates the store's webhook to this instance, or brings the one already there up to date. */
export async function ensureWaffoWebhook(
  client: Pick<WaffoClient, "mode" | "listWebhooks" | "createWebhook" | "updateWebhook">,
  input: { existingId: string | null; webhookUrl: string },
): Promise<{ status: "created" | "exists"; id: string }> {
  const wanted = { url: input.webhookUrl, events: WAFFO_REQUIRED_EVENTS };
  // A webhook belongs to one environment for good.
  const webhooks = (await client.listWebhooks()).filter(
    (webhook) => webhook.channel === "http" && webhook.testMode === (client.mode === "sandbox"),
  );
  const existing =
    webhooks.find((webhook) => webhook.id === input.existingId) ??
    webhooks.find((webhook) => webhook.url === input.webhookUrl);
  if (!existing) return { status: "created", id: await client.createWebhook(wanted) };
  const complete = WAFFO_REQUIRED_EVENTS.every((event) => existing.events?.includes(event));
  if (existing.url !== input.webhookUrl || !complete) {
    await client.updateWebhook(existing.id, wanted);
  }
  return { status: "exists", id: existing.id };
}

/** The merchant's account behind a key, with Waffo's refusals told apart from being unreachable. */
async function readAccount(client: Pick<WaffoClient, "account">) {
  try {
    return await client.account();
  } catch (error) {
    if (error instanceof WaffoApiError && error.status < 500 && error.status !== 429) {
      throw new ServiceError(
        "invalid_key",
        "Waffo Pancake did not accept this merchant ID and private key",
        400,
      );
    }
    throw new ServiceError(
      "provider_unreachable",
      "Could not reach Waffo Pancake to check the key",
      502,
    );
  }
}

/**
 * Checks the key with Waffo, picks the store, stores everything (the key encrypted), creates the
 * webhook and imports the products.
 */
export async function saveWaffoConfig(
  deps: SetupDeps,
  input: { merchantId: string; apiKey: string; storeId?: string | null; mode?: ProviderMode },
  actorUserId: string,
): Promise<{ ok: true; mode: ProviderMode; webhook: WaffoWebhookSetup }> {
  const { db, env } = deps;
  waffoCredentials.assertNotManagedByEnvironment(env, "Waffo Pancake billing");
  const before = await readWaffoCredentials(db, env);
  const apiKey = enteredOrSavedKey(input.apiKey, before);
  const merchantId = input.merchantId.trim();
  await importRsaKey(apiKey, "sign").catch(() => {
    throw new ServiceError(
      "invalid_key",
      "This is not a Waffo Pancake private key. Paste the whole key file downloaded when you created the API key.",
      400,
    );
  });

  const connect = (storeId: string, mode: ProviderMode) =>
    createWaffoClient({
      merchantId,
      privateKey: apiKey,
      storeId,
      mode,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
  const account = await readAccount(connect("", input.mode ?? before.mode));
  const mode: ProviderMode = account.environment
    ? account.environment === "prod"
      ? "live"
      : "sandbox"
    : (input.mode ?? before.mode);
  const wantedStore = input.storeId?.trim();
  const store = wantedStore
    ? account.stores.find(({ id }) => id === wantedStore)
    : account.stores.length === 1
      ? account.stores[0]
      : undefined;
  if (!store) {
    throw new ServiceError(
      "unknown_store",
      wantedStore
        ? "This Waffo Pancake account has no store with this ID"
        : "This Waffo Pancake account has several stores: enter the ID of the one to connect",
      400,
    );
  }

  const client = connect(store.id, mode);
  const webhookUrl = billingWebhookUrl(deps.appUrl, "waffo");
  const previousId = before.storeId === store.id ? before.webhookEndpointId : null;
  let webhook: WaffoWebhookSetup;
  let webhookEndpointId: string | null = null;
  if (!isPublicHttpsUrl(webhookUrl)) {
    webhook = "needs_public_url";
  } else {
    try {
      const ensured = await ensureWaffoWebhook(client, { existingId: previousId, webhookUrl });
      webhook = ensured.status;
      webhookEndpointId = ensured.id;
    } catch (error) {
      console.warn("[waffo] webhook setup failed", error);
      webhook = "failed";
    }
  }

  await waffoCredentials.save(db, env, {
    apiKey,
    mode,
    config: { merchantId, storeId: store.id, webhookEndpointId, keyValid: true },
    actorUserId,
    audit: { provider: "waffo", storeId: store.id, webhook, mode },
  });
  // Best effort: programs can select the products right away.
  await importWaffoCatalog(db, client).catch(() => {});
  return { ok: true, mode, webhook };
}

/** Read-only check that the saved key still opens the connected store. */
export async function testWaffoConnection(
  deps: Pick<SetupDeps, "db" | "env" | "fetch">,
): Promise<{ ok: true; mode: ProviderMode }> {
  const credentials = await readWaffoCredentials(deps.db, deps.env);
  const client = waffoClientFor(credentials, deps.fetch ? { fetch: deps.fetch } : {});
  if (!client) throw NOT_CONFIGURED();
  const { stores } = await readAccount(client);
  if (!stores.some(({ id }) => id === client.storeId)) {
    throw new ServiceError(
      "unknown_store",
      "This Waffo Pancake account has no store with this ID",
      400,
    );
  }
  if (credentials.source === "database") {
    await providerConfigStore("billing", "waffo").patchConfig(
      deps.db,
      { keyValid: true },
      new Date(),
    );
  }
  return { ok: true, mode: credentials.mode };
}

/** Imports the products with the saved key (the setup page's "Import products" button). */
export async function importWaffoCatalogForDeps(
  deps: Pick<SetupDeps, "db" | "env">,
): Promise<{ products: number; prices: number }> {
  const client = waffoClientFor(await readWaffoCredentials(deps.db, deps.env));
  if (!client) throw NOT_CONFIGURED();
  return importWaffoCatalog(deps.db, client);
}

/** Forgets the credentials and, best effort, removes the webhook created in the store. */
export async function disconnectWaffo(
  deps: Pick<SetupDeps, "db" | "env" | "fetch">,
  actorUserId: string,
): Promise<void> {
  waffoCredentials.assertNotManagedByEnvironment(deps.env, "Waffo Pancake billing");
  const credentials = await readWaffoCredentials(deps.db, deps.env);
  const client = waffoClientFor(credentials, deps.fetch ? { fetch: deps.fetch } : {});
  if (client && credentials.webhookEndpointId) {
    await client.deleteWebhook(credentials.webhookEndpointId).catch(() => {});
  }
  await waffoCredentials.remove(deps.db, deps.env, actorUserId);
}
