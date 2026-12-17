import { verifyDodoWebhook } from "@betterrewards/dodo";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { configSave } from "../../../provider-admin";
import type { BillingConnector } from "../../connector";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import { ingestWebBillingWebhook } from "../../web/ingest";
import { createDodoClient } from "./client";
import { dodoCredentials } from "./config";
import type { DodoEnv } from "./env";
import { translateDodoEvent } from "./process";
import { createDodoPromotionCodeIssuer } from "./promotion-codes";
import { dodoConfigInput } from "./schema";
import {
  dodoAdminView,
  dodoConnection,
  importDodoCatalogForDeps,
  saveDodoConfig,
  testDodoConnection,
} from "./setup";

export { dodoCredentials };

export const dodoConnector = {
  ...billingProviderInfo("dodo"),
  connection: (db, env) => dodoConnection(db, env),
  admin: {
    view: ({ db, env, appUrl }) => dodoAdminView({ db, env, appUrl }),
    save: configSave(dodoConfigInput, async ({ db, env, appUrl }, input, actorUserId) =>
      saveDodoConfig({ db, env, appUrl }, input, actorUserId),
    ),
    disconnect: ({ db, env }, actorUserId) => dodoCredentials.remove(db, env, actorUserId),
    test: ({ db, env }) => testDodoConnection({ db, env }),
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "dodo", limit),
  },
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "dodo",
    ingest: async ({ request, db, env, jobs }) => {
      const credentials = await dodoCredentials.read(db, env);
      const client = credentials.apiKey
        ? createDodoClient({ apiKey: credentials.apiKey, mode: credentials.mode })
        : null;
      return ingestWebBillingWebhook({
        request,
        provider: "dodo",
        secret: credentials.webhookSecret,
        verify: ({ headers, body, secret, now }) =>
          verifyDodoWebhook({ headers, body, secret, now }),
        translate: (rawEvent, verified) =>
          translateDodoEvent({
            event: rawEvent,
            webhookId: typeof verified === "string" ? verified : "",
            mode: credentials.mode,
            db,
            client,
          }),
        db,
        jobs,
        env: {
          AUTH_SECRET: env.AUTH_SECRET,
          PREVIOUS_AUTH_SECRET: env.PREVIOUS_AUTH_SECRET,
        },
      });
    },
  },
  async promotionCodes({ db, env }) {
    const credentials = await dodoCredentials.read(db, env);
    if (!credentials.apiKey) return null;
    const client = createDodoClient({ apiKey: credentials.apiKey, mode: credentials.mode });
    return createDodoPromotionCodeIssuer(client);
  },
} satisfies BillingConnector<DodoEnv>;

export { importDodoCatalogForDeps, latestBillingEventAt };
