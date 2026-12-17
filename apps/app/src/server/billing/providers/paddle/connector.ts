import { billingProviderInfo } from "../../../../lib/billing-providers";
import { latestBillingEventAt, listBillingEvents } from "../../events";
import type { BillingConnector } from "../../connector";
import { billingWebhookUrl } from "../../connector";
import { configSave } from "../../../provider-admin";
import { ServiceError } from "../../../services/errors";
import { listProviderWebCatalog } from "../../web/catalog";
import { webCredentialStore } from "../../web/credentials";
import { buildWebBillingView } from "../../web/view";
import type { PaddleEnv } from "./env";
import { paddleConfigInput } from "./schema";

export const paddleCredentials = webCredentialStore({
  provider: "paddle",
  env: (env: PaddleEnv) => ({
    apiKey: env.PADDLE_API_KEY,
    webhookSecret: env.PADDLE_WEBHOOK_SECRET,
  }),
});

/** Paddle's setup actions; the API client, webhook and event mapping fill these in Phase 1. */
export const paddleConnector = {
  ...billingProviderInfo("paddle"),
  async connection(db) {
    const state = await paddleCredentials.readState(db);
    return { connected: false, verified: false, mode: state?.mode ?? "sandbox" };
  },
  admin: {
    async view({ db, env, appUrl }) {
      const credentials = await paddleCredentials.read(db, env);
      const [catalog, lastEventAt] = await Promise.all([
        listProviderWebCatalog(db, "paddle"),
        latestBillingEventAt(db, "paddle"),
      ]);
      return buildWebBillingView({
        webhookUrl: billingWebhookUrl(appUrl, "paddle"),
        credentials,
        requiredEvents: [],
        catalog,
        lastEventAt,
        connected: false,
        verified: false,
      });
    },
    save: configSave(paddleConfigInput, async ({ db, env }, input, actorUserId) => {
      await paddleCredentials.save(db, env, {
        apiKey: input.apiKey,
        webhookSecret: input.webhookSecret,
        mode: input.mode,
        actorUserId,
        audit: { provider: "paddle" },
      });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => paddleCredentials.remove(db, env, actorUserId),
    async test() {
      throw new ServiceError(
        "not_implemented",
        "Paddle connection checks are added with its API client",
        501,
      );
    },
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "paddle", limit),
  },
} satisfies BillingConnector<PaddleEnv>;
