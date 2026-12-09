import { payPalConfigInput } from "./schema";
import { configSave } from "../../../provider-admin";
import type { PayoutProviderModule } from "../../types";
import { createPayPalPayoutClient } from "./client";
import {
  disconnectPayPalConfig,
  getPayPalPublicView,
  type PayPalEnv,
  readPayPalConfig,
  savePayPalConfig,
} from "./config";

export const paypalProvider = {
  id: "paypal",
  isEnabled: async (db, env) => (await readPayPalConfig(db, env)).enabled,
  async open(deps) {
    const config = await readPayPalConfig(deps.db, deps.env);
    return {
      enabled: config.enabled,
      client: createPayPalPayoutClient(config, { fetch: deps.fetch }),
    };
  },
  admin: {
    view: ({ db, env, appUrl }) => getPayPalPublicView(db, env, appUrl),
    save: configSave(payPalConfigInput, async ({ db, env }, input, actorUserId) => {
      await savePayPalConfig(db, env, { ...input, actorUserId });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => disconnectPayPalConfig(db, env, actorUserId),
  },
} satisfies PayoutProviderModule<PayPalEnv>;
