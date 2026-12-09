import { optionalEnvString, type ProviderEnvOf } from "../../../env-fields";

/** This integration's environment variables (they override its saved settings when set). */
export const stripeEnvShape = {
  /** Owner's own Stripe restricted key (rk_...). Optional so the app can boot before setup. */
  STRIPE_API_KEY: optionalEnvString,
  /** Signing secret of the owner's webhook endpoint (whsec_...). */
  STRIPE_WEBHOOK_SECRET: optionalEnvString,
};

export type StripeEnv = ProviderEnvOf<typeof stripeEnvShape>;
