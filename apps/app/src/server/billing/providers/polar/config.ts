import { webCredentialStore } from "../../web/credentials";
import type { PolarEnv } from "./env";

/**
 * Polar's stored credentials in `billing_provider_configs` (`provider = "polar"`), overridden
 * by `POLAR_ACCESS_TOKEN` / `POLAR_WEBHOOK_SECRET` when present.
 */
export const polarCredentials = webCredentialStore({
  provider: "polar",
  env: (env: PolarEnv) => ({
    apiKey: env.POLAR_ACCESS_TOKEN,
    webhookSecret: env.POLAR_WEBHOOK_SECRET,
    mode: env.POLAR_MODE,
  }),
});
