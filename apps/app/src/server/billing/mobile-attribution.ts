import { and, eq } from "drizzle-orm";
import { constantTimeEqual } from "../crypto";
import type { Database } from "../db/index";
import { clicks, mobileAttributionTokens, partners, programs, settings } from "../db/schema/index";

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
): Promise<BindResult> {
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
    return { ok: true, bound: true };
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

/** `bound: false` when the account stays with the click it was bound to before. */
export type BindResult = { ok: true; bound: boolean } | { ok: false; reason: "unknown_click" };

const DAY_MS = 86_400_000;

type BindingClick = {
  id: string;
  source: "snippet" | "short_link" | "code";
  createdAt: Date;
  attributionModel: "last_click" | "first_click";
  attributionWindowDays: number;
};

async function bindingClick(db: Database, clickId: string): Promise<BindingClick | null> {
  const [row] = await db
    .select({
      id: clicks.id,
      source: clicks.source,
      createdAt: clicks.createdAt,
      attributionModel: programs.attributionModel,
      attributionWindowDays: programs.attributionWindowDays,
    })
    .from(clicks)
    .innerJoin(partners, eq(partners.id, clicks.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(clicks.id, clickId));
  return row ?? null;
}

/**
 * Whether an account keeps the click it is bound to rather than take `next`. The binding routes
 * are public, so they follow the same rules the SDK keeps on the device:
 * - a click older than the bound one never replaces it (a delayed retry from another device, a
 *   replayed id);
 * - under first-click attribution the first click holds for its window, unless the user enters a
 *   code, which always replaces a link.
 */
function keepsBoundClick(current: BindingClick, next: BindingClick, now: Date): boolean {
  if (current.id === next.id) return false;
  if (next.createdAt.getTime() < current.createdAt.getTime()) return true;
  if (next.source === "code" || current.attributionModel !== "first_click") return false;
  return current.createdAt.getTime() + current.attributionWindowDays * DAY_MS > now.getTime();
}

/**
 * Persists a mapping from an app-managed mobile account identifier (StoreKit 2 UUID or Google Play
 * obfuscatedExternalAccountId) to a tracked BetterRewards click, unless the account keeps the
 * click it is bound to ({@link keepsBoundClick}).
 */
export async function bindMobileAttributionToken(
  db: Database,
  input: {
    platform: "ios" | "android";
    externalAccountId: string;
    clickId: string;
    now?: Date;
  },
): Promise<BindResult> {
  const click = await bindingClick(db, input.clickId);
  if (!click) return { ok: false, reason: "unknown_click" };

  const normalizedId = normalizeExternalAccountId(input.platform, input.externalAccountId);
  const [existing] = await db
    .select({ clickId: mobileAttributionTokens.clickId })
    .from(mobileAttributionTokens)
    .where(
      and(
        eq(mobileAttributionTokens.platform, input.platform),
        eq(mobileAttributionTokens.externalAccountId, normalizedId),
      ),
    );
  const current = existing ? await bindingClick(db, existing.clickId) : null;
  if (current && keepsBoundClick(current, click, input.now ?? new Date())) {
    return { ok: true, bound: false };
  }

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
  return { ok: true, bound: true };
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
