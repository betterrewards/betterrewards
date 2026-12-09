import { billingProviderInfo } from "../../../../lib/billing-providers";
import { providerConfigStore } from "../../../provider-config";
import { listBillingProviderEvents } from "../../canonical";
import { revenueCatConfigInput } from "./schema";
import { configSave } from "../../../provider-admin";
import type { BillingConnector } from "../../connector";
import {
  disconnectRevenueCatConfig,
  getRevenueCatPublicView,
  readRevenueCatConfig,
  type RevenueCatEnv,
  saveRevenueCatConfig,
} from "./config";
import { ingestRevenueCatWebhook } from "./process";

export const revenueCatConnector = {
  ...billingProviderInfo("revenuecat"),
  async connection(db, env) {
    if (!env) {
      const state = await providerConfigStore("billing", "revenuecat").readState(db);
      return { connected: state?.enabled ?? false, verified: true, mode: state?.mode ?? "sandbox" };
    }
    const config = await readRevenueCatConfig(db, env);
    return { connected: config.enabled, verified: true, mode: config.mode };
  },
  admin: {
    view: ({ db, env, appUrl, canEdit }) => getRevenueCatPublicView(db, env, appUrl, canEdit),
    save: configSave(revenueCatConfigInput, async ({ db, env }, input, actorUserId) => {
      await saveRevenueCatConfig(db, env, { ...input, actorUserId });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => disconnectRevenueCatConfig(db, env, actorUserId),
  },
  events: {
    list: (db, limit) => listBillingProviderEvents(db, "revenuecat", limit),
  },
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "revenuecat",
    ingest: (deps) => ingestRevenueCatWebhook(deps),
  },
} satisfies BillingConnector<RevenueCatEnv>;
