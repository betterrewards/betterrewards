import type { BillingProvider } from "../../lib/provider-ids";
import type { z } from "zod";
import type { ProviderEnvOf } from "../env-fields";
import { appStoreEnvShape } from "./providers/app-store/env";
import { creemEnvShape } from "./providers/creem/env";
import { dodoEnvShape } from "./providers/dodo/env";
import { googlePlayEnvShape } from "./providers/google-play/env";
import { paddleEnvShape } from "./providers/paddle/env";
import { polarEnvShape } from "./providers/polar/env";
import { revenueCatEnvShape } from "./providers/revenuecat/env";
import { stripeEnvShape } from "./providers/stripe/env";
import { waffoEnvShape } from "./providers/waffo/env";

// Each billing provider declares its own environment variables in `providers/<provider>/env.ts`.
// Keyed by BillingProvider so a provider added to the protocol does not compile until listed here.

const BILLING_ENV_SHAPES = {
  stripe: stripeEnvShape,
  paddle: paddleEnvShape,
  polar: polarEnvShape,
  creem: creemEnvShape,
  dodo: dodoEnvShape,
  waffo: waffoEnvShape,
  app_store: appStoreEnvShape,
  google_play: googlePlayEnvShape,
  revenuecat: revenueCatEnvShape,
} satisfies Record<BillingProvider, z.ZodRawShape>;

export const billingProviderEnvShape = {
  ...BILLING_ENV_SHAPES.stripe,
  ...BILLING_ENV_SHAPES.paddle,
  ...BILLING_ENV_SHAPES.polar,
  ...BILLING_ENV_SHAPES.creem,
  ...BILLING_ENV_SHAPES.dodo,
  ...BILLING_ENV_SHAPES.waffo,
  ...BILLING_ENV_SHAPES.app_store,
  ...BILLING_ENV_SHAPES.google_play,
  ...BILLING_ENV_SHAPES.revenuecat,
};

/** What any billing connector may read from the environment. */
export type BillingConnectorEnv = ProviderEnvOf<typeof billingProviderEnvShape>;
