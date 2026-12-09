import { optionalEnvString, optionalProviderMode, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const paypalEnvShape = {
  /** Optional PayPal Payouts API credentials (override database config when set). */
  PAYPAL_CLIENT_ID: optionalEnvString,
  PAYPAL_CLIENT_SECRET: optionalEnvString,
  PAYPAL_WEBHOOK_ID: optionalEnvString,
  PAYPAL_MODE: optionalProviderMode,
};

export type PayPalEnv = ProviderEnvOf<typeof paypalEnvShape>;
