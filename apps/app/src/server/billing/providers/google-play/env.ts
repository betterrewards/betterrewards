import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const googlePlayEnvShape = {
  /** Optional Google Play Billing credentials (override database config when set). */
  GOOGLE_PLAY_PACKAGE_NAME: optionalEnvString,
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: optionalEnvString,
  GOOGLE_PLAY_WEBHOOK_TOKEN: optionalEnvString,
  GOOGLE_PLAY_MODE: optionalProviderMode,
};

export type GooglePlayEnv = ProviderEnvOf<typeof googlePlayEnvShape>;
