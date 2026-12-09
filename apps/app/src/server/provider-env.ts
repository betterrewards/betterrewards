import { z } from "zod";
import type { ProviderMode } from "./provider-config";

const optionalEnvString = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

const optionalProviderMode = z
  .enum(["sandbox", "live", ""])
  .optional()
  .transform((value): ProviderMode | undefined => (value ? value : undefined));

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

export const stripeEnvShape = {
  /** Owner's own Stripe restricted key (rk_...). Optional so the app can boot before setup. */
  STRIPE_API_KEY: optionalEnvString,
  /** Signing secret of the owner's webhook endpoint (whsec_...). */
  STRIPE_WEBHOOK_SECRET: optionalEnvString,
};

export const appleIapEnvShape = {
  /**
   * Optional App Store connection (overrides the database config when set): the bundle id and
   * an App Store Connect API Team key (App Manager role): Key ID, Issuer ID, .p8 contents.
   */
  APPLE_IAP_KEY_ID: optionalEnvString,
  APPLE_IAP_ISSUER_ID: optionalEnvString,
  APPLE_IAP_BUNDLE_ID: optionalEnvString,
  APPLE_IAP_PRIVATE_KEY: optionalEnvString,
  APPLE_IAP_MODE: optionalProviderMode,
};

export const googlePlayEnvShape = {
  /** Optional Google Play Billing credentials (override database config when set). */
  GOOGLE_PLAY_PACKAGE_NAME: optionalEnvString,
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: optionalEnvString,
  GOOGLE_PLAY_WEBHOOK_TOKEN: optionalEnvString,
  GOOGLE_PLAY_MODE: optionalProviderMode,
};

export const revenueCatEnvShape = {
  /** Optional RevenueCat webhook credentials (override database config when set). */
  REVENUECAT_WEBHOOK_SECRET: optionalEnvString,
  REVENUECAT_MODE: optionalProviderMode,
};

export const paypalEnvShape = {
  /** Optional PayPal Payouts API credentials (override database config when set). */
  PAYPAL_CLIENT_ID: optionalEnvString,
  PAYPAL_CLIENT_SECRET: optionalEnvString,
  PAYPAL_WEBHOOK_ID: optionalEnvString,
  PAYPAL_MODE: optionalProviderMode,
};

export const wiseEnvShape = {
  /** Optional Wise Business API credentials (override database config when set). */
  WISE_API_TOKEN: optionalEnvString,
  WISE_PROFILE_ID: optionalEnvString,
  WISE_SCA_PRIVATE_KEY: optionalEnvString,
  WISE_SOURCE_CURRENCY: optionalEnvString,
  WISE_MODE: optionalProviderMode,
};

export const billingProviderEnvShape = {
  ...stripeEnvShape,
  ...appleIapEnvShape,
  ...googlePlayEnvShape,
  ...revenueCatEnvShape,
};

export const payoutProviderEnvShape = {
  ...paypalEnvShape,
  ...wiseEnvShape,
};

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
  return {
    PREVIOUS_AUTH_SECRET: env?.PREVIOUS_AUTH_SECRET,
    STRIPE_API_KEY: env?.STRIPE_API_KEY,
    STRIPE_WEBHOOK_SECRET: env?.STRIPE_WEBHOOK_SECRET,
    APPLE_IAP_KEY_ID: env?.APPLE_IAP_KEY_ID,
    APPLE_IAP_ISSUER_ID: env?.APPLE_IAP_ISSUER_ID,
    APPLE_IAP_BUNDLE_ID: env?.APPLE_IAP_BUNDLE_ID,
    APPLE_IAP_PRIVATE_KEY: env?.APPLE_IAP_PRIVATE_KEY,
    APPLE_IAP_MODE: env?.APPLE_IAP_MODE,
    GOOGLE_PLAY_PACKAGE_NAME: env?.GOOGLE_PLAY_PACKAGE_NAME,
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: env?.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
    GOOGLE_PLAY_WEBHOOK_TOKEN: env?.GOOGLE_PLAY_WEBHOOK_TOKEN,
    GOOGLE_PLAY_MODE: env?.GOOGLE_PLAY_MODE,
    REVENUECAT_WEBHOOK_SECRET: env?.REVENUECAT_WEBHOOK_SECRET,
    REVENUECAT_MODE: env?.REVENUECAT_MODE,
    PAYPAL_CLIENT_ID: env?.PAYPAL_CLIENT_ID,
    PAYPAL_CLIENT_SECRET: env?.PAYPAL_CLIENT_SECRET,
    PAYPAL_WEBHOOK_ID: env?.PAYPAL_WEBHOOK_ID,
    PAYPAL_MODE: env?.PAYPAL_MODE,
    WISE_API_TOKEN: env?.WISE_API_TOKEN,
    WISE_PROFILE_ID: env?.WISE_PROFILE_ID,
    WISE_SCA_PRIVATE_KEY: env?.WISE_SCA_PRIVATE_KEY,
    WISE_SOURCE_CURRENCY: env?.WISE_SOURCE_CURRENCY,
    WISE_MODE: env?.WISE_MODE,
    AUTH_SECRET: env?.AUTH_SECRET ?? authSecret,
  };
}
