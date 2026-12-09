import { z } from "zod";

/** What the Wise channel card saves. Client-safe: the setup form and its server function share it. */
export const wiseConfigInput = z.object({
  enabled: z.boolean(),
  mode: z.enum(["sandbox", "live"]),
  apiToken: z.string().trim().max(512).nullable().optional(),
  profileId: z.string().trim().max(64).nullable().optional(),
  sourceCurrency: z.string().trim().max(8).nullable().optional(),
});
