import type { Database } from "../../../db/index";
import { configString } from "../../../provider-config";
import { type WebBillingCredentials, webCredentialStore } from "../../web/credentials";
import { createWaffoClient, type WaffoClient } from "./client";
import type { WaffoEnv } from "./env";

/**
 * Waffo's stored credentials: the RSA private key is the `apiKey`, overridden by
 * WAFFO_PRIVATE_KEY. Waffo signs webhooks with its own platform key, so there is no secret to keep.
 */
export const waffoCredentials = webCredentialStore({
  provider: "waffo",
  env: (env: WaffoEnv) => ({ apiKey: env.WAFFO_PRIVATE_KEY, mode: env.WAFFO_MODE }),
});

export type WaffoCredentials = WebBillingCredentials & {
  merchantId: string | null;
  /** One key covers every store of the merchant; this instance follows one of them. */
  storeId: string | null;
  keyValid: boolean;
};

/** The key with the merchant and store it is used for (all from the environment, or all saved). */
export async function readWaffoCredentials(db: Database, env: WaffoEnv): Promise<WaffoCredentials> {
  const [credentials, state] = await Promise.all([
    waffoCredentials.read(db, env),
    waffoCredentials.readState(db),
  ]);
  const managed = waffoCredentials.managedByEnvironment(env);
  const config = state?.config ?? {};
  return {
    ...credentials,
    merchantId: managed
      ? (env.WAFFO_MERCHANT_ID ?? null)
      : (configString(config, "merchantId") ?? null),
    storeId: managed ? (env.WAFFO_STORE_ID ?? null) : (configString(config, "storeId") ?? null),
    keyValid: managed || config.keyValid === true,
  };
}

/** The API client of the connected store; null until the key, merchant and store are all known. */
export function waffoClientFor(
  credentials: Pick<WaffoCredentials, "apiKey" | "merchantId" | "storeId" | "mode">,
  options: { fetch?: typeof fetch } = {},
): WaffoClient | null {
  const { apiKey, merchantId, storeId, mode } = credentials;
  if (!apiKey || !merchantId || !storeId) return null;
  return createWaffoClient({ privateKey: apiKey, merchantId, storeId, mode, ...options });
}
