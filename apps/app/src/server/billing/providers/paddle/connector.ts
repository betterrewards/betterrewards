import { PADDLE_REQUIRED_EVENTS } from "@betterrewards/paddle";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import type { BillingConnector } from "../../connector";
import { billingWebhookUrl } from "../../connector";
import { configSave } from "../../../provider-admin";
import { listProviderWebCatalog } from "../../web/catalog";
import { buildWebBillingView } from "../../web/view";
import { paddleCredentials, resolvePaddleConnection } from "./config";
import type { PaddleEnv } from "./env";
import { ingestPaddleWebhook } from "./process";
import { paddlePromotionCodes } from "./promotion-codes";
import { paddleConfigInput } from "./schema";
import { savePaddleConfig, testPaddleConnection } from "./setup";

export { paddleCredentials };

export const paddleConnector = {
  ...billingProviderInfo("paddle"),
  async connection(db, env) {
    return (await resolvePaddleConnection(db, env)).connection;
  },
  admin: {
    async view({ db, env, appUrl }) {
      const [{ credentials, connection }, catalog, lastEventAt] = await Promise.all([
        resolvePaddleConnection(db, env),
        listProviderWebCatalog(db, "paddle"),
        latestBillingEventAt(db, "paddle"),
      ]);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "paddle"),
        credentials: credentials ?? {
          apiKey: null,
          webhookSecret: null,
          mode: connection.mode,
          source: "none",
          webhookEndpointId: null,
        },
        requiredEvents: PADDLE_REQUIRED_EVENTS,
        catalog,
        lastEventAt,
        connected: connection.connected,
        verified: connection.verified,
      });
    },
    save: configSave(paddleConfigInput, async ({ db, env, appUrl }, input, actorUserId) =>
      savePaddleConfig(
        { db, env, appUrl },
        { apiKey: input.apiKey, webhookSecret: input.webhookSecret, mode: input.mode },
        actorUserId,
      ),
    ),
    disconnect: ({ db, env }, actorUserId) => paddleCredentials.remove(db, env, actorUserId),
    async test({ db, env }) {
      return testPaddleConnection(db, env);
    },
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "paddle", limit),
  },
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "paddle",
    ingest: (deps) => ingestPaddleWebhook(deps),
  },
  async promotionCodes({ db, env }) {
    return paddlePromotionCodes(db, env);
  },
} satisfies BillingConnector<PaddleEnv>;
