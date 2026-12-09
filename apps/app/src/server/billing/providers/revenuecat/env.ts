import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const revenueCatEnvShape = {
  /** Optional RevenueCat webhook credentials (override database config when set). */
  REVENUECAT_WEBHOOK_SECRET: optionalEnvString,
  REVENUECAT_MODE: optionalProviderMode,
};

export type RevenueCatEnv = ProviderEnvOf<typeof revenueCatEnvShape>;
