import { optionalEnvString, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const paddleEnvShape = {
  PADDLE_API_KEY: optionalEnvString,
  PADDLE_WEBHOOK_SECRET: optionalEnvString,
};

export type PaddleEnv = ProviderEnvOf<typeof paddleEnvShape>;
