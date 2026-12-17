import { optionalEnvString, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const dodoEnvShape = {
  DODO_API_KEY: optionalEnvString,
  DODO_WEBHOOK_SECRET: optionalEnvString,
};

export type DodoEnv = ProviderEnvOf<typeof dodoEnvShape>;
