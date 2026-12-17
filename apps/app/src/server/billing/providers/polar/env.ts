import { optionalEnvString, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const polarEnvShape = {
  POLAR_ACCESS_TOKEN: optionalEnvString,
  POLAR_WEBHOOK_SECRET: optionalEnvString,
};

export type PolarEnv = ProviderEnvOf<typeof polarEnvShape>;
