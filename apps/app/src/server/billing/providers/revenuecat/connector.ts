import { providerConfigStore } from "../../../provider-config";
import type { BillingConnector } from "../../connector";
import { readRevenueCatConfig } from "./config";

export const revenueCatConnector = {
  id: "revenuecat",
  defaultPlatforms: ["ios", "android"],
  tracking: "app",
  async connection(db, env) {
    if (!env) {
      const state = await providerConfigStore("billing", "revenuecat").readState(db);
      return { connected: state?.enabled ?? false, verified: true, mode: state?.mode ?? "sandbox" };
    }
    const config = await readRevenueCatConfig(db, env);
    return { connected: config.enabled, verified: true, mode: config.mode };
  },
} satisfies BillingConnector;
