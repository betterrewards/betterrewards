import { providerConfigStore } from "../../../provider-config";
import { QUEUES } from "../../../queue";
import type { BillingConnector } from "../../connector";
import { storeClientsEnvFromProcess } from "../../store-clients";
import { readAppleIapConfig } from "./config";
import { syncAppleNotificationHistory } from "./process";

export const appleIapConnector = {
  id: "apple_iap",
  defaultPlatforms: ["ios"],
  tracking: "app",
  async connection(db, env) {
    if (!env) {
      const state = await providerConfigStore("billing", "apple_iap").readState(db);
      return { connected: state?.enabled ?? false, verified: true, mode: state?.mode ?? "sandbox" };
    }
    const config = await readAppleIapConfig(db, env);
    return { connected: config.enabled, verified: true, mode: config.mode };
  },
  sync: {
    queue: QUEUES.appleIapSync,
    run: (deps) =>
      syncAppleNotificationHistory({
        db: deps.db,
        env: storeClientsEnvFromProcess(deps.authSecret),
        jobs: deps.jobs,
        fetch: deps.fetch,
        now: deps.now,
      }),
  },
} satisfies BillingConnector;
