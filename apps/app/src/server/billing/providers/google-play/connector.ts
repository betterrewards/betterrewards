import { providerConfigStore } from "../../../provider-config";
import { QUEUES } from "../../../queue";
import type { BillingConnector } from "../../connector";
import { storeClientsEnvFromProcess } from "../../store-clients";
import { readGooglePlayConfig } from "./config";
import { syncGooglePlayReconciliation } from "./process";

export const googlePlayConnector = {
  id: "google_play",
  defaultPlatforms: ["android"],
  tracking: "app",
  async connection(db, env) {
    if (!env) {
      const state = await providerConfigStore("billing", "google_play").readState(db);
      return { connected: state?.enabled ?? false, verified: true, mode: state?.mode ?? "sandbox" };
    }
    const config = await readGooglePlayConfig(db, env);
    return { connected: config.enabled, verified: true, mode: config.mode };
  },
  sync: {
    queue: QUEUES.googlePlaySync,
    run: (deps) =>
      syncGooglePlayReconciliation({
        db: deps.db,
        env: storeClientsEnvFromProcess(deps.authSecret),
        jobs: deps.jobs,
        now: deps.now,
      }),
  },
} satisfies BillingConnector;
