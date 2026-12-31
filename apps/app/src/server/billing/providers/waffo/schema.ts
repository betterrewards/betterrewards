import { z } from "zod";

/** What the Waffo setup form saves. Client-safe: the form and its server function share it. */
export const waffoConfigInput = z.object({
  merchantId: z.string().trim().min(1).max(100),
  /** The RSA private key downloaded when the API key was created: bare Base64 or PEM. Empty keeps the saved one. */
  apiKey: z.string().trim().max(10_000),
  /** May be left out when the merchant has one store. */
  storeId: z.string().trim().max(100).nullable().optional(),
  mode: z.enum(["sandbox", "live"]).optional(),
});
