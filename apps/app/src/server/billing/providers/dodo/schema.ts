import { z } from "zod";

/** What the Dodo Payments setup form saves. Client-safe: the form and its server function share it. */
export const dodoConfigInput = z.object({
  apiKey: z.string().trim().min(1).max(500),
  /** Signing secret of a manually created endpoint; omitted when the API manages it. */
  webhookSecret: z.string().trim().max(500).nullable().optional(),
  mode: z.enum(["sandbox", "live"]).optional(),
});
