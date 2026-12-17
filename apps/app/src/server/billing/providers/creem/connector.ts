import { CREEM_REQUIRED_EVENTS } from "@betterrewards/creem";
import { eq } from "drizzle-orm";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import type { BillingConnection, BillingConnector } from "../../connector";
import { billingWebhookUrl } from "../../connector";
import { billingEvents } from "../../../db/schema/index";
import { configSave } from "../../../provider-admin";
import { listProviderWebCatalog } from "../../web/catalog";
import { buildWebBillingView } from "../../web/view";
import { createCreemClient } from "./client";
import { creemCredentials, creemEffectiveMode, readCreemStoredFlags } from "./config";
import type { CreemEnv } from "./env";
import { ingestCreemWebhook } from "./process";
import { createCreemPromotionCodes } from "./promotion-codes";
import { creemConfigInput } from "./schema";
import { disconnectCreemConfig, saveCreemConfig, testCreemConnection } from "./setup";

async function creemEventCount(
  db: Parameters<typeof creemCredentials.readState>[0],
): Promise<number> {
  return db.$count(billingEvents, eq(billingEvents.provider, "creem"));
}

async function creemConnectionState(
  db: Parameters<typeof creemCredentials.readState>[0],
  env: CreemEnv | null,
): Promise<BillingConnection> {
  const eventCount = await creemEventCount(db);
  if (!env) {
    const state = await creemCredentials.readState(db);
    const flags = await readCreemStoredFlags(db);
    return {
      connected: Boolean(state?.hasSecrets && flags.keyValid),
      verified: flags.keyValid && (flags.webhookConfigured || eventCount > 0),
      mode: state?.mode ?? "sandbox",
    };
  }
  const credentials = await creemCredentials.read(db, env);
  const flags = await readCreemStoredFlags(db);
  const keyValid =
    credentials.apiKeySource === "environment"
      ? credentials.apiKey !== null
      : Boolean(credentials.apiKey && flags.keyValid);
  return {
    connected: Boolean(credentials.apiKey && keyValid),
    verified: keyValid && (credentials.webhookSecret !== null || eventCount > 0),
    mode: creemEffectiveMode(credentials),
  };
}

export { creemCredentials };

export const creemConnector = {
  ...billingProviderInfo("creem"),
  connection: (db, env) => creemConnectionState(db, env),
  admin: {
    async view({ db, env, appUrl }) {
      const [credentials, flags, catalog, lastEventAt, eventCount] = await Promise.all([
        creemCredentials.read(db, env),
        readCreemStoredFlags(db),
        listProviderWebCatalog(db, "creem"),
        latestBillingEventAt(db, "creem"),
        creemEventCount(db),
      ]);
      const keyValid =
        credentials.apiKeySource === "environment"
          ? credentials.apiKey !== null
          : Boolean(credentials.apiKey && flags.keyValid);
      const connected = Boolean(credentials.apiKey && keyValid);
      const verified = keyValid && (credentials.webhookSecret !== null || eventCount > 0);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "creem"),
        credentials: { ...credentials, mode: creemEffectiveMode(credentials) },
        requiredEvents: credentials.apiKey ? [...CREEM_REQUIRED_EVENTS] : [],
        catalog,
        lastEventAt,
        connected,
        verified,
      });
    },
    save: configSave(creemConfigInput, async ({ db, env, appUrl }, input, actorUserId) =>
      saveCreemConfig({ db, env, appUrl }, input, actorUserId),
    ),
    disconnect: ({ db, env }, actorUserId) => disconnectCreemConfig({ db, env }, actorUserId),
    test: ({ db, env }) => testCreemConnection({ db, env }),
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "creem", limit),
  },
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "creem",
    ingest: (deps) => ingestCreemWebhook(deps),
  },
  async promotionCodes({ db, env }) {
    const credentials = await creemCredentials.read(db, env);
    if (!credentials.apiKey) return null;
    const client = createCreemClient({
      apiKey: credentials.apiKey,
      mode: creemEffectiveMode(credentials),
    });
    return createCreemPromotionCodes(client);
  },
} satisfies BillingConnector<CreemEnv>;
