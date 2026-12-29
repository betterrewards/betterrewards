import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { users } from "../db/schema/index";

// The name and photo an account shows come from the provider it signs in with. better-auth copies
// them only when that sign-in creates the account, so one made another way (create-owner, an
// email link) would stay without them.

const claimsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional().catch(undefined),
  picture: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .optional()
    .catch(undefined),
});

/** What an ID token says about the person. better-auth checked the token when it received it. */
function profileClaims(idToken: string): z.infer<typeof claimsSchema> {
  try {
    const payload = Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8");
    return claimsSchema.parse(JSON.parse(payload));
  } catch {
    return {};
  }
}

/** On every sign-in with a provider: its photo, and its name for an account that has none. */
export async function copyProviderProfile(
  db: Database,
  account: { userId: string; idToken?: string | null },
): Promise<void> {
  if (!account.idToken) return;
  const { name, picture } = profileClaims(account.idToken);
  if (!name && !picture) return;
  await db
    .update(users)
    .set({
      ...(picture ? { image: picture } : {}),
      ...(name
        ? { name: sql`case when trim(${users.name}) = '' then ${name} else ${users.name} end` }
        : {}),
    })
    .where(eq(users.id, account.userId));
}
