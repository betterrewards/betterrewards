import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const appStoreEnvShape = {
  /**
   * Optional App Store connection (overrides the database config when set): the bundle id and
   * an App Store Connect API Team key (App Manager role): Key ID, Issuer ID, .p8 contents.
   */
  APP_STORE_KEY_ID: optionalEnvString,
  APP_STORE_ISSUER_ID: optionalEnvString,
  APP_STORE_BUNDLE_ID: optionalEnvString,
  APP_STORE_PRIVATE_KEY: optionalEnvString,
  APP_STORE_MODE: optionalProviderMode,
};

export type AppStoreEnv = ProviderEnvOf<typeof appStoreEnvShape>;
