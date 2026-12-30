import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { constantTimeEqual } from "../crypto";
import type { Database, Executor, Transaction } from "../db/index";
import { lockKey } from "../db/lock";
import { installCheckClickId } from "../services/install";
import {
  type ClickContext,
  type ClickSecretsEnv,
  findClick,
  type RecordedClick,
} from "../tracking/click-ids";
import {
  mobileAttributionTokens,
  partners,
  programs,
  referredUsers,
  settings,
} from "../db/schema/index";

/** Where the app identified the user: a store platform, or the website (`web`). */
export type AccountPlatform = "ios" | "android" | "web";

/** StoreKit 2 UUIDs are stored lower case; Play's obfuscated account id is stored as given. */
export function normalizeExternalAccountId(platform: AccountPlatform, id: string): string {
  return platform === "ios" ? id.trim().toLowerCase() : id.trim();
}

/** How an account id is matched: trimmed, case-insensitive (a UUID may arrive in either case). */
const accountKey = (id: string) => id.trim().toLowerCase();

/**
 * Serializes the bindings of one account, on either platform: each reads the current binding
 * before it writes, and two requests at once (a link opened while the app binds a code) must not
 * both pass the rules and leave the older click.
 */
async function lockAccount(tx: Transaction, accountId: string): Promise<void> {
  const key = `mobile-binding:${accountKey(accountId)}`;
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(key)})`);
}

/**
 * The click an app account is bound to, whichever platform bound it: a user who enters a code
 * on an iPhone and subscribes on an Android phone is the same customer. Ids match ignoring case;
 * when the account was bound on both platforms the latest binding counts, which the binding
 * rules ({@link keepsBoundClick}) only let move forward.
 */
export async function findAccountBinding(
  db: Executor,
  accountIds: readonly string[],
): Promise<{ clickId: string; boundAt: Date } | null> {
  const keys = [...new Set(accountIds.map(accountKey).filter(Boolean))];
  if (keys.length === 0) return null;
  const [bound] = await db
    .select({
      clickId: mobileAttributionTokens.clickId,
      boundAt: mobileAttributionTokens.updatedAt,
    })
    .from(mobileAttributionTokens)
    .where(inArray(mobileAttributionTokens.accountKey, keys))
    .orderBy(desc(mobileAttributionTokens.updatedAt))
    .limit(1);
  return bound ?? null;
}

/**
 * Identifies the app's own user as the holder of an attribution id, from any route that takes one
 * (`POST /api/track/identify`, an entered code, a link click): binds the account to the click and
 * counts the user for the partner it ends up with ({@link countReferredUser}). The install
 * check's test click is not a real click: it is remembered on its own, so a Sandbox purchase for
 * the owner's test account proves the path, and it counts no one.
 */
export async function identifyAccount(
  db: Database,
  input: {
    platform: AccountPlatform;
    externalAccountId: string;
    clickId: string;
    env: ClickSecretsEnv;
    now: Date;
    /** The app says the user just signed up. */
    signup?: boolean;
  },
): Promise<BindResult> {
  if (constantTimeEqual(input.clickId, installCheckClickId(input.env.AUTH_SECRET))) {
    const binding = {
      platform: input.platform,
      externalAccountId: normalizeExternalAccountId(input.platform, input.externalAccountId),
      clickId: input.clickId,
      boundAt: input.now.toISOString(),
    };
    await db
      .insert(settings)
      .values({ id: 1, installCheckBinding: binding })
      .onConflictDoUpdate({
        target: [settings.tenantId, settings.id],
        set: { installCheckBinding: binding },
      });
    return { ok: true, bound: true };
  }
  return bindMobileAttributionToken(db, input);
}

/**
 * The install check's click for a purchase by one of these accounts (the store's verified
 * `appAccountToken` / `obfuscatedAccountId`, or RevenueCat's user ids), when the owner's test
 * device bound it, on either platform, matched like {@link findAccountBinding}.
 */
export async function installCheckClickFor(
  db: Database,
  accountIds: readonly string[],
): Promise<{ clickId: string; boundAt: Date } | null> {
  const [row] = await db
    .select({ binding: settings.installCheckBinding })
    .from(settings)
    .where(eq(settings.id, 1));
  const binding = row?.binding;
  if (!binding) return null;
  const matches = accountIds.some((id) => accountKey(id) === accountKey(binding.externalAccountId));
  return matches ? { clickId: binding.clickId, boundAt: new Date(binding.boundAt) } : null;
}

/** `bound: false` when the account stays with the click it was bound to before. */
export type BindResult = { ok: true; bound: boolean } | { ok: false; reason: "unknown_click" };

const DAY_MS = 86_400_000;

type BindingClick = RecordedClick & {
  attributionModel: "last_click" | "first_click";
  attributionWindowDays: number;
};

async function bindingClick(ctx: ClickContext, clickId: string): Promise<BindingClick | null> {
  const click = await findClick(ctx, clickId);
  if (!click) return null;
  const [rules] = await ctx.db
    .select({
      attributionModel: programs.attributionModel,
      attributionWindowDays: programs.attributionWindowDays,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, click.partnerId));
  return rules ? { ...click, ...rules } : null;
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
  if (current.clickId === next.clickId) return false;
  if (next.createdAt.getTime() < current.createdAt.getTime()) return true;
  if (next.source === "code" || current.attributionModel !== "first_click") return false;
  return current.createdAt.getTime() + current.attributionWindowDays * DAY_MS > now.getTime();
}

/** How many users one click can count: a phone shared in a family, not a script. */
export const MAX_USERS_PER_CLICK = 3;

/**
 * Counts the account as a user the partner of `click` brought, once per partner, and stamps its
 * sign-up when the app says it signed up. A click counts at most {@link MAX_USERS_PER_CLICK}
 * users: the identify route is public, so a partner could otherwise inflate their own numbers
 * with made-up ids. Runs under the account's lock, so one account never races itself.
 */
async function countReferredUser(
  tx: Transaction,
  click: BindingClick,
  account: string,
  signup: boolean,
): Promise<void> {
  const key = accountKey(account);
  const own = and(eq(referredUsers.partnerId, click.partnerId), eq(referredUsers.accountKey, key));
  const [counted] = await tx
    .select({ signedUpAt: referredUsers.signedUpAt })
    .from(referredUsers)
    .where(own);
  if (counted) {
    if (signup && !counted.signedUpAt) {
      await tx
        .update(referredUsers)
        .set({ signedUpAt: sql`clock_timestamp()` })
        .where(own);
    }
    return;
  }
  const [{ users } = { users: 0 }] = await tx
    .select({ users: count() })
    .from(referredUsers)
    .where(eq(referredUsers.clickId, click.clickId));
  if (users >= MAX_USERS_PER_CLICK) return;
  await tx
    .insert(referredUsers)
    .values({
      partnerId: click.partnerId,
      accountKey: key,
      clickId: click.clickId,
      firstSeenAt: sql`clock_timestamp()`,
      signedUpAt: signup ? sql`clock_timestamp()` : null,
    })
    .onConflictDoNothing();
}

/**
 * Persists a mapping from the app's own account id (StoreKit 2 UUID, Google Play
 * obfuscatedExternalAccountId, RevenueCat app user id, or the site's user id) to a tracked
 * BetterRewards click, unless the account keeps the click it is bound to on either platform
 * ({@link keepsBoundClick}). Either way the account counts as a user of the partner it stays
 * with.
 */
export async function bindMobileAttributionToken(
  db: Database,
  input: {
    platform: AccountPlatform;
    externalAccountId: string;
    clickId: string;
    env: ClickSecretsEnv;
    now?: Date;
    signup?: boolean;
  },
): Promise<BindResult> {
  const click = await bindingClick({ db, env: input.env }, input.clickId);
  if (!click) return { ok: false, reason: "unknown_click" };

  const normalizedId = normalizeExternalAccountId(input.platform, input.externalAccountId);
  return db.transaction(async (tx): Promise<BindResult> => {
    await lockAccount(tx, normalizedId);
    // The click purchases on either platform resolve to, so the rules hold across platforms.
    const existing = await findAccountBinding(tx, [normalizedId]);
    // The same click again (each sign-in, each visit) keeps the time it was first bound: moved
    // forward, a purchase made in between and reported later (the App Store's history is read every
    // 12 hours) would look older than its binding and be credited to nobody.
    if (existing?.clickId === click.clickId) {
      await countReferredUser(tx, click, normalizedId, input.signup ?? false);
      return { ok: true, bound: true };
    }
    const current = existing
      ? await bindingClick({ db: tx, env: input.env }, existing.clickId)
      : null;
    if (current && keepsBoundClick(current, click, input.now ?? new Date())) {
      await countReferredUser(tx, current, normalizedId, input.signup ?? false);
      return { ok: true, bound: false };
    }
    // The binding's time is read under the lock (not the transaction's start, which `now()`
    // gives): the latest binding is the one purchases follow, so it must be the one written last.
    const boundAt = sql`clock_timestamp()`;
    await tx
      .insert(mobileAttributionTokens)
      .values({
        platform: input.platform,
        externalAccountId: normalizedId,
        clickId: click.clickId,
        createdAt: boundAt,
        updatedAt: boundAt,
      })
      .onConflictDoUpdate({
        target: [
          mobileAttributionTokens.platform,
          mobileAttributionTokens.externalAccountId,
          mobileAttributionTokens.tenantId,
        ],
        set: { clickId: click.clickId, updatedAt: boundAt },
      });
    await countReferredUser(tx, click, normalizedId, input.signup ?? false);
    return { ok: true, bound: true };
  });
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
 * 3. Persists `(platform, verifiedExternalAccountId) -> attributionId` when the account has no
 *    binding on either platform, so subsequent renewals and 12h reconciliation resolve
 *    automatically without re-sending.
 */
export async function verifyAndBindConversionAttribution(
  db: Database,
  input: {
    platform: "ios" | "android";
    verifiedExternalAccountId: string | undefined;
    claimedExternalAccountId: string | undefined;
    attributionId: string | undefined;
    purchasedAt: Date;
    env: ClickSecretsEnv;
  },
): Promise<string | null> {
  const verified = input.verifiedExternalAccountId?.trim();
  const claimed = input.claimedExternalAccountId?.trim();
  const attributionId = input.attributionId?.trim();
  if (!verified || !claimed || !attributionId) return null;

  const normVerified = input.platform === "ios" ? verified.toLowerCase() : verified;
  const normClaimed = input.platform === "ios" ? claimed.toLowerCase() : claimed;
  if (!constantTimeEqual(normVerified, normClaimed)) return null;

  const click = await findClick({ db, env: input.env }, attributionId);
  if (!click) return null;
  if (click.createdAt.getTime() > input.purchasedAt.getTime() + 5_000) return null;

  // Remembered for later purchases only when the account has no binding yet, on either platform:
  // a newer row on this platform would otherwise take over the account from its binding there.
  await db.transaction(async (tx) => {
    await lockAccount(tx, normVerified);
    if (await findAccountBinding(tx, [normVerified])) return;
    await tx
      .insert(mobileAttributionTokens)
      .values({
        platform: input.platform,
        externalAccountId: normVerified,
        clickId: click.clickId,
        createdAt: sql`clock_timestamp()`,
        updatedAt: sql`clock_timestamp()`,
      })
      .onConflictDoNothing({
        target: [
          mobileAttributionTokens.platform,
          mobileAttributionTokens.externalAccountId,
          mobileAttributionTokens.tenantId,
        ],
      });
  });
  return click.clickId;
}
