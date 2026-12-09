import { z } from "zod";

/** What the App Store setup form saves. Client-safe: the setup form and its server function share it. */
export const appleIapConfigInput = z.object({
  enabled: z.boolean(),
  mode: z.enum(["sandbox", "live"]),
  bundleId: z.string().trim().max(255).nullable().optional(),
  keyId: z.string().trim().max(64).nullable().optional(),
  issuerId: z.string().trim().max(128).nullable().optional(),
  privateKeyPem: z.string().trim().max(8192).nullable().optional(),
});
