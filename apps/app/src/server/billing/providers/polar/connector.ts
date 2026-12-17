import { billingProviderInfo } from "../../../../lib/billing-providers";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import type { BillingConnector } from "../../connector";
import { billingWebhookUrl } from "../../connector";
import { configSave } from "../../../provider-admin";
import { ServiceError } from "../../../services/errors";
import { listProviderWebCatalog } from "../../web/catalog";
import { webCredentialStore } from "../../web/credentials";
import { buildWebBillingView } from "../../web/view";
import type { PolarEnv } from "./env";
import { polarConfigInput } from "./schema";

export const polarCredentials = webCredentialStore({
  provider: "polar",
  env: (env: PolarEnv) => ({
    apiKey: env.POLAR_ACCESS_TOKEN,
    webhookSecret: env.POLAR_WEBHOOK_SECRET,
  }),
});

/** Polar's setup actions; the API client, webhook and event mapping fill these in Phase 1. */
export const polarConnector = {
  ...billingProviderInfo("polar"),
  async connection(db) {
    const state = await polarCredentials.readState(db);
    return { connected: false, verified: false, mode: state?.mode ?? "sandbox" };
  },
  admin: {
    async view({ db, env, appUrl }) {
      const credentials = await polarCredentials.read(db, env);
      const [catalog, lastEventAt] = await Promise.all([
        listProviderWebCatalog(db, "polar"),
        latestBillingEventAt(db, "polar"),
      ]);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "polar"),
        credentials,
        requiredEvents: [],
        catalog,
        lastEventAt,
        connected: false,
        verified: false,
      });
    },
    save: configSave(polarConfigInput, async ({ db, env }, input, actorUserId) => {
      await polarCredentials.save(db, env, {
        apiKey: input.apiKey,
        webhookSecret: input.webhookSecret,
        mode: input.mode,
        actorUserId,
        audit: { provider: "polar" },
      });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => polarCredentials.remove(db, env, actorUserId),
    async test() {
      throw new ServiceError(
        "not_implemented",
        "Polar connection checks are added with its API client",
        501,
      );
    },
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "polar", limit),
  },
} satisfies BillingConnector<PolarEnv>;
