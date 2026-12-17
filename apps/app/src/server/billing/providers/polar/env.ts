import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const polarEnvShape = {
  POLAR_ACCESS_TOKEN: optionalEnvString,
  POLAR_WEBHOOK_SECRET: optionalEnvString,
  /** sandbox or live: a Polar token does not say which environment issued it. */
  POLAR_MODE: optionalProviderMode,
};

export type PolarEnv = ProviderEnvOf<typeof polarEnvShape>;
