import { z } from "zod";

/** What the PayPal channel card saves. Client-safe: the setup form and its server function share it. */
export const payPalConfigInput = z.object({
  enabled: z.boolean(),
  mode: z.enum(["sandbox", "live"]),
  clientId: z.string().trim().max(256).nullable().optional(),
  clientSecret: z.string().trim().max(256).nullable().optional(),
  webhookId: z.string().trim().max(128).nullable().optional(),
});
