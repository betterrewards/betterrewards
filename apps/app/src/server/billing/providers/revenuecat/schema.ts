import { z } from "zod";

/** What the RevenueCat setup form saves. Client-safe: the setup form and its server function share it. */
export const revenueCatConfigInput = z.object({
  enabled: z.boolean(),
  mode: z.enum(["sandbox", "live"]),
  webhookSecret: z.string().trim().max(256).nullable().optional(),
  rotateWebhookSecret: z.boolean().optional(),
});
