import { z } from "zod";

/** The restricted key the Stripe setup form saves. Client-safe: the form and its server function share it. */
export const stripeKeyInput = z.object({ apiKey: z.string().trim().min(1).max(300) });

/** The manual fallback: the signing secret of an endpoint the owner made in Stripe. */
export const stripeWebhookSecretInput = z.object({ secret: z.string().trim().min(1).max(300) });
