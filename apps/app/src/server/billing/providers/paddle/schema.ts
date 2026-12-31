import { z } from "zod";

/** What the Paddle setup form saves. Client-safe: the form and its server function share it. */
export const paddleConfigInput = z.object({
  /** Empty keeps the saved key. */
  apiKey: z.string().trim().max(500),
  /** Signing secret of a manually created endpoint; omitted when the API manages it. */
  webhookSecret: z.string().trim().max(500).nullable().optional(),
  mode: z.enum(["sandbox", "live"]).optional(),
});
