import { wiseConfigInput } from "./schema";
import { configSave } from "../../../provider-admin";
import type { PayoutProviderModule } from "../../types";
import { createWisePayoutClient } from "./client";
import {
  disconnectWiseConfig,
  getWisePublicView,
  readWiseConfig,
  saveWiseConfig,
  type WiseEnv,
} from "./config";

export const wiseProvider = {
  id: "wise",
  isEnabled: async (db, env) => (await readWiseConfig(db, env)).enabled,
  async open(deps) {
    const config = await readWiseConfig(deps.db, deps.env);
    return {
      enabled: config.enabled,
      client: createWisePayoutClient(config, { fetch: deps.fetch }),
    };
  },
  admin: {
    view: ({ db, env, appUrl }) => getWisePublicView(db, env, appUrl),
    save: configSave(wiseConfigInput, async ({ db, env }, input, actorUserId) => {
      await saveWiseConfig(db, env, { ...input, actorUserId });
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => disconnectWiseConfig(db, env, actorUserId),
  },
} satisfies PayoutProviderModule<WiseEnv>;
