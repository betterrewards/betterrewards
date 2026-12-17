import { webCredentialStore } from "../../web/credentials";
import { dodoModeFromApiKey } from "./client";
import type { DodoEnv } from "./env";

/**
 * Dodo Payments credentials in `billing_provider_configs` (`provider = 'dodo'`): API key and
 * webhook signing secret sealed with AUTH_SECRET, overridden by DODO_API_KEY /
 * DODO_WEBHOOK_SECRET when set (managed by environment then, refusing edits).
 */
export const dodoCredentials = webCredentialStore({
  provider: "dodo",
  env: (env: DodoEnv) => ({
    apiKey: env.DODO_API_KEY,
    webhookSecret: env.DODO_WEBHOOK_SECRET,
    // A tagged key implies its mode even with no stored row; untagged legacy keys default sandbox.
    mode: dodoModeFromApiKey(env.DODO_API_KEY) ?? undefined,
  }),
});

export type { DodoEnv };
