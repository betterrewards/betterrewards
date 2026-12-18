import { z } from "zod";

// The ids of the billing providers and payout channels an instance can connect, and the
// platforms a billing provider covers. Client-safe: the setup pages, the Admin API and the
// server all read these.

export const billingProviderSchema = z.enum([
  "stripe",
  "paddle",
  "polar",
  "creem",
  "dodo",
  "app_store",
  "google_play",
  "revenuecat",
]);
export type BillingProvider = z.infer<typeof billingProviderSchema>;

/** Platforms a billing provider actually covers. */
export const billingPlatformSchema = z.enum(["web", "ios", "android"]);
export type BillingPlatform = z.infer<typeof billingPlatformSchema>;

export const billingModeSchema = z.enum(["live", "sandbox"]);
export type BillingMode = z.infer<typeof billingModeSchema>;

/** Payout channels with an API the instance can pay through. */
export const payoutProviderSchema = z.enum(["paypal", "wise"]);
export type PayoutProvider = z.infer<typeof payoutProviderSchema>;

/** The product an instance presents, from Settings: the Admin API publishes it as it is. */
export const productProfileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  websiteUrl: z
    .url()
    .max(2048)
    .refine((url) => url.startsWith("https://"), "must be https")
    .nullable(),
  logoUrl: z.string().max(2048).nullable(),
  about: z.string().trim().max(2000).nullable(),
});
export type ProductProfile = z.infer<typeof productProfileSchema>;
