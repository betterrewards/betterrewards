import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const wiseEnvShape = {
  /** Optional Wise Business API credentials (override database config when set). */
  WISE_API_TOKEN: optionalEnvString,
  WISE_PROFILE_ID: optionalEnvString,
  WISE_SCA_PRIVATE_KEY: optionalEnvString,
  WISE_SOURCE_CURRENCY: optionalEnvString,
  WISE_MODE: optionalProviderMode,
};

export type WiseEnv = ProviderEnvOf<typeof wiseEnvShape>;
