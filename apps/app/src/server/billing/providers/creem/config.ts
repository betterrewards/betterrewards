import { webCredentialStore, type WebBillingCredentials } from "../../web/credentials";
import type { CreemEnv } from "./env";
import { creemModeFromKey, type CreemMode } from "./client";

/** Creem's credentials: API key and webhook signing secret (environment wins over saved). */
export const creemCredentials = webCredentialStore({
  provider: "creem",
  env: (env: CreemEnv) => ({
    apiKey: env.CREEM_API_KEY,
    webhookSecret: env.CREEM_WEBHOOK_SECRET,
    // Only test keys have a prefix of their own (creem_test_); any other key from the environment
    // is a live key, so it must not fall back to the test API.
    mode: env.CREEM_API_KEY ? (creemModeFromKey(env.CREEM_API_KEY) ?? "live") : undefined,
  }),
});

/** The mode the key belongs to: `creem_test_` is the sandbox, else the mode found when it was saved. */
export function creemEffectiveMode(
  credentials: Pick<WebBillingCredentials, "apiKey" | "mode">,
): CreemMode {
  return (credentials.apiKey ? creemModeFromKey(credentials.apiKey) : null) ?? credentials.mode;
}

export type CreemStoredFlags = {
  keyValid: boolean;
  webhookConfigured: boolean;
};

/** Non-secret setup flags from the stored row, read without opening secrets. */
export async function readCreemStoredFlags(
  db: Parameters<typeof creemCredentials.readState>[0],
): Promise<CreemStoredFlags> {
  const state = await creemCredentials.readState(db);
  return {
    keyValid: state?.config.keyValid === true,
    webhookConfigured: state?.config.webhookConfigured === true,
  };
}
