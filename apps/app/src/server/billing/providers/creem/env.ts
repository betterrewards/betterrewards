import { optionalEnvString, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const creemEnvShape = {
  CREEM_API_KEY: optionalEnvString,
  CREEM_WEBHOOK_SECRET: optionalEnvString,
};

export type CreemEnv = ProviderEnvOf<typeof creemEnvShape>;
