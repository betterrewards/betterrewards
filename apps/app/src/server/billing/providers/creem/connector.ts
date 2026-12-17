import { billingProviderInfo } from "../../../../lib/billing-providers";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import type { BillingConnector } from "../../connector";
import { billingWebhookUrl } from "../../connector";
import { configSave } from "../../../provider-admin";
import { ServiceError } from "../../../services/errors";
import { listProviderWebCatalog } from "../../web/catalog";
import { webCredentialStore } from "../../web/credentials";
import { buildWebBillingView } from "../../web/view";
import type { CreemEnv } from "./env";
import { creemConfigInput } from "./schema";

export const creemCredentials = webCredentialStore({
  provider: "creem",
  env: (env: CreemEnv) => ({
    apiKey: env.CREEM_API_KEY,
    webhookSecret: env.CREEM_WEBHOOK_SECRET,
  }),
});

/** Creem's setup actions; the API client, webhook and event mapping fill these in Phase 1. */
export const creemConnector = {
  ...billingProviderInfo("creem"),
  async connection(db) {
    const state = await creemCredentials.readState(db);
    return { connected: false, verified: false, mode: state?.mode ?? "sandbox" };
  },
  admin: {
    async view({ db, env, appUrl }) {
      const credentials = await creemCredentials.read(db, env);
      const [catalog, lastEventAt] = await Promise.all([
        listProviderWebCatalog(db, "creem"),
        latestBillingEventAt(db, "creem"),
      ]);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "creem"),
        credentials,
        requiredEvents: [],
        catalog,
        lastEventAt,
        connected: false,
        verified: false,
      });
    },
    save: configSave(creemConfigInput, async ({ db, env }, input, actorUserId) => {
      await creemCredentials.save(db, env, {
        apiKey: input.apiKey,
        webhookSecret: input.webhookSecret,
        mode: input.mode,
        actorUserId,
        audit: { provider: "creem" },
      });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => creemCredentials.remove(db, env, actorUserId),
    async test() {
      throw new ServiceError(
        "not_implemented",
        "Creem connection checks are added with its API client",
        501,
      );
    },
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "creem", limit),
  },
} satisfies BillingConnector<CreemEnv>;
