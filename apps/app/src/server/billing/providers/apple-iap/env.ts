import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const appleIapEnvShape = {
  /**
   * Optional App Store connection (overrides the database config when set): the bundle id and
   * an App Store Connect API Team key (App Manager role): Key ID, Issuer ID, .p8 contents.
   */
  APPLE_IAP_KEY_ID: optionalEnvString,
  APPLE_IAP_ISSUER_ID: optionalEnvString,
  APPLE_IAP_BUNDLE_ID: optionalEnvString,
  APPLE_IAP_PRIVATE_KEY: optionalEnvString,
  APPLE_IAP_MODE: optionalProviderMode,
};

export type AppleIapEnv = ProviderEnvOf<typeof appleIapEnvShape>;
