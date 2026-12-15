import { eq } from "drizzle-orm";
import { constantTimeEqual } from "../crypto";
import type { Database } from "../db/index";
import { clicks, mobileAttributionTokens, settings } from "../db/schema/index";

type MobilePlatform = "ios" | "android";

/** StoreKit 2 UUIDs compare case-insensitively; Play's obfuscated account id compares as is. */
export function normalizeExternalAccountId(platform: MobilePlatform, id: string): string {
  return platform === "ios" ? id.trim().toLowerCase() : id.trim();
}

/**
 * Binds the app's own user id to an attribution id the app holds, from any route that takes one
 * (an entered code, a link click, `POST /api/track/bind`). The install check's test click is not
 * a real click: it is remembered on its own, so a Sandbox purchase for the owner's test account
 * proves the path.
 */
export async function bindAppAccount(
  db: Database,
  input: {
    platform: MobilePlatform;
    externalAccountId: string;
    clickId: string;
    installCheckClickId: string;
    now: Date;
  },
): Promise<{ ok: true } | { ok: false; reason: "unknown_click" }> {
  if (constantTimeEqual(input.clickId, input.installCheckClickId)) {
    const binding = {
      platform: input.platform,
      externalAccountId: normalizeExternalAccountId(input.platform, input.externalAccountId),
      clickId: input.clickId,
      boundAt: input.now.toISOString(),
    };
    await db
      .insert(settings)
      .values({ id: 1, installCheckBinding: binding })
      .onConflictDoUpdate({ target: settings.id, set: { installCheckBinding: binding } });
    return { ok: true };
  }
  return bindMobileAttributionToken(db, input);
}

/**
 * The install check's click for a purchase by one of these accounts (the store's verified
 * `appAccountToken` / `obfuscatedAccountId`, or RevenueCat's user ids), when the owner's test
 * device bound it. `platform` null matches either (RevenueCat).
 */
export async function installCheckClickFor(
  db: Database,
  platform: MobilePlatform | null,
  accountIds: readonly string[],
): Promise<{ clickId: string; boundAt: Date } | null> {
  const [row] = await db
    .select({ binding: settings.installCheckBinding })
    .from(settings)
    .where(eq(settings.id, 1));
  const binding = row?.binding;
  if (!binding || (platform && binding.platform !== platform)) return null;
  const matches = accountIds.some(
    (id) => normalizeExternalAccountId(binding.platform, id) === binding.externalAccountId,
  );
  return matches ? { clickId: binding.clickId, boundAt: new Date(binding.boundAt) } : null;
}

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

  const normalizedId = normalizeExternalAccountId(input.platform, input.externalAccountId);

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
