import type { BillingProvider } from "@betterrewards/protocol";
import type { z } from "zod";
import type { ProviderEnvOf } from "../env-fields";
import { appleIapEnvShape } from "./providers/apple-iap/env";
import { googlePlayEnvShape } from "./providers/google-play/env";
import { revenueCatEnvShape } from "./providers/revenuecat/env";
import { stripeEnvShape } from "./providers/stripe/env";

// Each billing provider declares its own environment variables in `providers/<provider>/env.ts`.
// Keyed by BillingProvider so a provider added to the protocol does not compile until listed here.

const BILLING_ENV_SHAPES = {
  stripe: stripeEnvShape,
  apple_iap: appleIapEnvShape,
  google_play: googlePlayEnvShape,
  revenuecat: revenueCatEnvShape,
} satisfies Record<BillingProvider, z.ZodRawShape>;

export const billingProviderEnvShape = {
  ...BILLING_ENV_SHAPES.stripe,
  ...BILLING_ENV_SHAPES.apple_iap,
  ...BILLING_ENV_SHAPES.google_play,
  ...BILLING_ENV_SHAPES.revenuecat,
};

/** What any billing connector may read from the environment. */
export type BillingConnectorEnv = ProviderEnvOf<typeof billingProviderEnvShape>;
