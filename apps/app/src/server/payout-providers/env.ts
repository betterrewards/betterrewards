import type { z } from "zod";
import type { ApiPayoutProvider } from "../../lib/payout-channels";
import type { ProviderEnvOf } from "../env-fields";
import { paypalEnvShape } from "./providers/paypal/env";
import { wiseEnvShape } from "./providers/wise/env";

// Each payout channel declares its own environment variables in `providers/<channel>/env.ts`.
// Keyed by ApiPayoutProvider so a channel added to the protocol does not compile until listed here.

const PAYOUT_ENV_SHAPES = {
  paypal: paypalEnvShape,
  wise: wiseEnvShape,
} satisfies Record<ApiPayoutProvider, z.ZodRawShape>;

export const payoutProviderEnvShape = {
  ...PAYOUT_ENV_SHAPES.paypal,
  ...PAYOUT_ENV_SHAPES.wise,
};

/** What any payout channel may read from the environment. */
export type PayoutProviderEnv = ProviderEnvOf<typeof payoutProviderEnvShape>;
