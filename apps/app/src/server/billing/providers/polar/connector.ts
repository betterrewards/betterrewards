import { POLAR_WEBHOOK_EVENTS } from "@betterrewards/polar";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { configSave } from "../../../provider-admin";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import { billingWebhookUrl, type BillingConnector } from "../../connector";
import { listProviderWebCatalog } from "../../web/catalog";
import { buildWebBillingView } from "../../web/view";
import { createPolarClient } from "./client";
import { polarCredentials } from "./config";
import type { PolarEnv } from "./env";
import { ingestPolarWebhook } from "./process";
import { createPolarPromotionCodes } from "./promotion-codes";
import { polarConfigInput } from "./schema";
import { savePolarConfig, testPolarConnection } from "./setup";

export { polarCredentials };

/** Polar's setup actions, credential connection state, webhook and promotion codes. */
export const polarConnector = {
  ...billingProviderInfo("polar"),
  async connection(db, env) {
    if (!env) {
      const state = await polarCredentials.readState(db);
      const keyVerified = state?.config.keyVerified === true;
      const webhookConfigured = state?.config.webhookConfigured === true;
      const connected = Boolean(state?.enabled && state.hasSecrets && webhookConfigured);
      return {
        connected,
        verified: connected && keyVerified,
        mode: state?.mode ?? "sandbox",
      };
    }
    const [credentials, state] = await Promise.all([
      polarCredentials.read(db, env),
      polarCredentials.readState(db),
    ]);
    const connected = Boolean(credentials.apiKey && credentials.webhookSecret);
    const keyVerified =
      credentials.source === "environment"
        ? credentials.apiKey !== null
        : state?.config.keyVerified === true;
    return {
      connected,
      verified: connected && keyVerified && credentials.webhookSecret !== null,
      mode: credentials.mode,
    };
  },
  admin: {
    async view({ db, env, appUrl }) {
      const [credentials, state, catalog, lastEventAt] = await Promise.all([
        polarCredentials.read(db, env),
        polarCredentials.readState(db),
        listProviderWebCatalog(db, "polar"),
        latestBillingEventAt(db, "polar"),
      ]);
      const keyVerified =
        credentials.source === "environment"
          ? credentials.apiKey !== null
          : state?.config.keyVerified === true;
      const connected = Boolean(credentials.apiKey && credentials.webhookSecret);
      const verified =
        Boolean(credentials.apiKey) &&
        keyVerified &&
        (credentials.webhookSecret !== null || lastEventAt !== null);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "polar"),
        credentials,
        requiredEvents: POLAR_WEBHOOK_EVENTS,
        catalog,
        lastEventAt,
        connected,
        verified,
      });
    },
    save: configSave(polarConfigInput, async ({ db, env, appUrl }, input, actorUserId) =>
      savePolarConfig({ db, env, appUrl }, input, actorUserId),
    ),
    disconnect: ({ db, env }, actorUserId) => polarCredentials.remove(db, env, actorUserId),
    test: ({ db, env }) => testPolarConnection({ db, env }),
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "polar", limit),
  },
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "polar",
    ingest: (deps) =>
      ingestPolarWebhook({
        request: deps.request,
        db: deps.db,
        env: deps.env,
        jobs: deps.jobs,
      }),
  },
  async promotionCodes({ db, env }) {
    const credentials = await polarCredentials.read(db, env);
    if (!credentials.apiKey) return null;
    return createPolarPromotionCodes(
      createPolarClient({ apiKey: credentials.apiKey, mode: credentials.mode }),
    );
  },
} satisfies BillingConnector<PolarEnv>;
