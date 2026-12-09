import { eq } from "drizzle-orm";
import { constantTimeEqual } from "../crypto";
import type { Database } from "../db/index";
import { clicks, mobileAttributionTokens } from "../db/schema/index";

/**
 * Persists a mapping from an app-managed mobile account identifier (StoreKit 2 UUID or Google Play
 * obfuscatedExternalAccountId) to a tracked BetterRewards click.
 */
export async function bindMobileAttributionToken(
  db: Database,
  input: {
    platform: "ios" | "android";
    externalAccountId: string;
    clickId: string;
  },
): Promise<{ ok: true } | { ok: false; reason: "unknown_click" }> {
  const [click] = await db
    .select({ id: clicks.id })
    .from(clicks)
    .where(eq(clicks.id, input.clickId));
  if (!click) return { ok: false, reason: "unknown_click" };

  const normalizedId =
    input.platform === "ios"
      ? input.externalAccountId.trim().toLowerCase()
      : input.externalAccountId.trim();

  await db
    .insert(mobileAttributionTokens)
    .values({
      platform: input.platform,
      externalAccountId: normalizedId,
      clickId: click.id,
    })
    .onConflictDoUpdate({
      target: [mobileAttributionTokens.platform, mobileAttributionTokens.externalAccountId],
      set: {
        clickId: click.id,
        updatedAt: new Date(),
      },
    });
  return { ok: true };
}

/**
 * Zero-trust inline binding during `POST /api/track/conversion` when the app's StoreKit 2
 * `appAccountToken` or Google Play `obfuscatedAccountId` is occupied by its own `userId`.
 *
 * Accepts a client-supplied `attributionId` ONLY when:
 * 1. `verifiedExternalAccountId` (from Apple's signed JWS or Google Play API) is non-empty and
 *    matches `claimedExternalAccountId` in constant time (proves the caller owns the purchase).
 * 2. `attributionId` exists in `clicks` and was created at or before `purchasedAt` (+5s skew)
 *    to prevent post-purchase retro-attribution.
 * 3. Persists `(platform, verifiedExternalAccountId) -> attributionId` (`onConflictDoNothing`)
 *    so subsequent renewals and 12h reconciliation resolve automatically without re-sending.
 */
export async function verifyAndBindConversionAttribution(
  db: Database,
  input: {
    platform: "ios" | "android";
    verifiedExternalAccountId: string | undefined;
    claimedExternalAccountId: string | undefined;
    attributionId: string | undefined;
    purchasedAt: Date;
  },
): Promise<string | null> {
  const verified = input.verifiedExternalAccountId?.trim();
  const claimed = input.claimedExternalAccountId?.trim();
  const attributionId = input.attributionId?.trim();
  if (!verified || !claimed || !attributionId) return null;

  const normVerified = input.platform === "ios" ? verified.toLowerCase() : verified;
  const normClaimed = input.platform === "ios" ? claimed.toLowerCase() : claimed;
  if (!constantTimeEqual(normVerified, normClaimed)) return null;

  const [click] = await db
    .select({ id: clicks.id, createdAt: clicks.createdAt })
    .from(clicks)
    .where(eq(clicks.id, attributionId));
  if (!click) return null;
  if (click.createdAt.getTime() > input.purchasedAt.getTime() + 5_000) return null;

  await db
    .insert(mobileAttributionTokens)
    .values({
      platform: input.platform,
      externalAccountId: normVerified,
      clickId: click.id,
    })
    .onConflictDoNothing({
      target: [mobileAttributionTokens.platform, mobileAttributionTokens.externalAccountId],
    });
  return click.id;
}
