import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const waffoEnvShape = {
  WAFFO_MERCHANT_ID: optionalEnvString,
  WAFFO_PRIVATE_KEY: optionalEnvString,
  WAFFO_STORE_ID: optionalEnvString,
  /** sandbox or live: a Waffo key does not say which environment it was created for. */
  WAFFO_MODE: optionalProviderMode,
  /** Replaces Waffo's built-in webhook key, should Waffo rotate it before this app is updated. */
  WAFFO_WEBHOOK_PUBLIC_KEY: optionalEnvString,
};

export type WaffoEnv = ProviderEnvOf<typeof waffoEnvShape>;
