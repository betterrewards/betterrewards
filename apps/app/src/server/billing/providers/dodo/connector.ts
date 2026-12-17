import { billingProviderInfo } from "../../../../lib/billing-providers";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import type { BillingConnector } from "../../connector";
import { billingWebhookUrl } from "../../connector";
import { configSave } from "../../../provider-admin";
import { ServiceError } from "../../../services/errors";
import { listProviderWebCatalog } from "../../web/catalog";
import { webCredentialStore } from "../../web/credentials";
import { buildWebBillingView } from "../../web/view";
import type { DodoEnv } from "./env";
import { dodoConfigInput } from "./schema";

export const dodoCredentials = webCredentialStore({
  provider: "dodo",
  env: (env: DodoEnv) => ({
    apiKey: env.DODO_API_KEY,
    webhookSecret: env.DODO_WEBHOOK_SECRET,
  }),
});

/** Dodo Payments' setup actions; the API client, webhook and event mapping fill these in Phase 1. */
export const dodoConnector = {
  ...billingProviderInfo("dodo"),
  async connection(db) {
    const state = await dodoCredentials.readState(db);
    return { connected: false, verified: false, mode: state?.mode ?? "sandbox" };
  },
  admin: {
    async view({ db, env, appUrl }) {
      const credentials = await dodoCredentials.read(db, env);
      const [catalog, lastEventAt] = await Promise.all([
        listProviderWebCatalog(db, "dodo"),
        latestBillingEventAt(db, "dodo"),
      ]);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "dodo"),
        credentials,
        requiredEvents: [],
        catalog,
        lastEventAt,
        connected: false,
        verified: false,
      });
    },
    save: configSave(dodoConfigInput, async ({ db, env }, input, actorUserId) => {
      await dodoCredentials.save(db, env, {
        apiKey: input.apiKey,
        webhookSecret: input.webhookSecret,
        mode: input.mode,
        actorUserId,
        audit: { provider: "dodo" },
      });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => dodoCredentials.remove(db, env, actorUserId),
    async test() {
      throw new ServiceError(
        "not_implemented",
        "Dodo Payments connection checks are added with its API client",
        501,
      );
    },
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "dodo", limit),
  },
} satisfies BillingConnector<DodoEnv>;
