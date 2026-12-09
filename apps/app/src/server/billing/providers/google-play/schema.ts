import { z } from "zod";

/** What the Google Play setup form saves. Client-safe: the setup form and its server function share it. */
export const googlePlayConfigInput = z.object({
  enabled: z.boolean(),
  mode: z.enum(["sandbox", "live"]),
  packageName: z.string().trim().max(255).nullable().optional(),
  serviceAccountJson: z.string().trim().max(16_384).nullable().optional(),
  webhookToken: z.string().trim().max(256).nullable().optional(),
  rotateWebhookToken: z.boolean().optional(),
});
