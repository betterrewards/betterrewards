import { billingProviderInfo } from "../../../../lib/billing-providers";
import { configSave } from "../../../provider-admin";
import type { BillingConnector } from "../../connector";
import { listBillingEvents } from "../../events";
import { readWaffoCredentials, waffoClientFor } from "./config";
import type { WaffoEnv } from "./env";
import { ingestWaffoWebhook } from "./process";
import { createWaffoPromotionCodes } from "./promotion-codes";
import { waffoConfigInput } from "./schema";
import {
  disconnectWaffo,
  saveWaffoConfig,
  testWaffoConnection,
  waffoAdminView,
  waffoConnection,
} from "./setup";

export const waffoConnector = {
  ...billingProviderInfo("waffo"),
  connection: (db, env) => waffoConnection(db, env),
  admin: {
    view: ({ db, env, appUrl }) => waffoAdminView({ db, env, appUrl }),
    save: configSave(waffoConfigInput, async ({ db, env, appUrl }, input, actorUserId) =>
      saveWaffoConfig({ db, env, appUrl }, input, actorUserId),
    ),
    disconnect: ({ db, env }, actorUserId) => disconnectWaffo({ db, env }, actorUserId),
    test: ({ db, env }) => testWaffoConnection({ db, env }),
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "waffo", limit),
  },
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "waffo",
    ingest: (deps) => ingestWaffoWebhook(deps),
  },
  async promotionCodes({ db, env }) {
    const client = waffoClientFor(await readWaffoCredentials(db, env));
    return client ? createWaffoPromotionCodes(client) : null;
  },
} satisfies BillingConnector<WaffoEnv>;
