import { z } from "zod";
import { billingProviderEnvShape } from "./billing/env";
import { payoutProviderEnvShape } from "./payout-providers/env";

// Every integration's environment variables together, for the app and the worker. Each provider
// declares its own in its folder (`env.ts`); `billing/env.ts` and `payout-providers/env.ts`
// collect them.

/**
 * Previous AUTH_SECRET kept temporarily during secret rotation so stored encrypted
 * credentials (provider keys, partner payee details, OAuth network keys) remain readable.
 */
export const secretRotationEnvShape = {
  PREVIOUS_AUTH_SECRET: z
    .string()
    .trim()
    .min(32)
    .optional()
    .or(z.literal("").transform(() => undefined)),
};

export { billingProviderEnvShape, payoutProviderEnvShape };

/** Shared by apps/app and apps/worker so every process parses identical provider settings. */
export const providerEnvShape = {
  ...secretRotationEnvShape,
  ...billingProviderEnvShape,
  ...payoutProviderEnvShape,
};

const providerEnvSchema = z.object(providerEnvShape);

export type ProviderEnvFields = z.infer<typeof providerEnvSchema>;
export type FullProviderEnv = { AUTH_SECRET: string } & ProviderEnvFields;

/**
 * Builds the complete provider env from a runtime-supplied env object (Cloudflare bindings,
 * parsed app/worker env) without touching `process.env`.
 */
export function resolveProviderEnv(
  authSecret: string,
  env?: Partial<FullProviderEnv>,
): FullProviderEnv {
  return { ...env, AUTH_SECRET: env?.AUTH_SECRET ?? authSecret };
}
