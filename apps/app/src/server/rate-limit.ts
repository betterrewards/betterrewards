import { lt, sql } from "drizzle-orm";
import type { Database } from "./db/index";
import { requestRateLimits } from "./db/schema/index";

export type RateLimitRule = { name: string; limit: number; windowSeconds: number };

/** Limits for public endpoints (per client IP) and sensitive authenticated actions (per user). */
export const RATE_LIMITS = {
  click: { name: "click", limit: 120, windowSeconds: 60 },
  redirect: { name: "redirect", limit: 240, windowSeconds: 60 },
  promotionCode: { name: "promotion-code", limit: 60, windowSeconds: 60 },
  stripeWebhook: { name: "stripe-webhook", limit: 600, windowSeconds: 60 },
  billingWebhook: { name: "billing-webhook", limit: 600, windowSeconds: 60 },
  payoutWebhook: { name: "payout-webhook", limit: 600, windowSeconds: 60 },
  join: { name: "join", limit: 10, windowSeconds: 600 },
  codeCheck: { name: "code-check", limit: 60, windowSeconds: 60 },
  proofUpload: { name: "proof-upload", limit: 20, windowSeconds: 600 },
  productImageUpload: { name: "product-image-upload", limit: 40, windowSeconds: 600 },
  logoUpload: { name: "logo-upload", limit: 20, windowSeconds: 600 },
  materialUpload: { name: "material-upload", limit: 20, windowSeconds: 600 },
  accountExport: { name: "account-export", limit: 10, windowSeconds: 3600 },
  partnerApply: { name: "partner-apply", limit: 10, windowSeconds: 600 },
  accountDelete: { name: "account-delete", limit: 5, windowSeconds: 3600 },
  partnerInvite: { name: "partner-invite", limit: 20, windowSeconds: 3600 },
  testWebhook: { name: "test-webhook", limit: 30, windowSeconds: 600 },
  /** Per Admin API token: generous for syncing readers, bounded for a leaked token. */
  adminApi: { name: "admin-api", limit: 600, windowSeconds: 60 },
  /** Per client IP, failed Admin API sign-ins: turns away a client trying tokens. */
  adminApiAuth: { name: "admin-api-auth", limit: 120, windowSeconds: 60 },
  /** Per account: tries at a code from the app, a recovery code or one sent by email. */
  confirmCode: { name: "confirm-code", limit: 5, windowSeconds: 600 },
  /** Per account: codes sent by email. */
  confirmEmail: { name: "confirm-email", limit: 5, windowSeconds: 3600 },
  /** Per recipient (hashed address): stops anyone flooding an inbox with sign-in links. */
  magicLinkEmail: { name: "magic-link-email", limit: 5, windowSeconds: 3600 },
} satisfies Record<string, RateLimitRule>;

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Fixed-window counter in Postgres (one upsert per request). Shared by every app replica,
 * so limits hold behind a load balancer. Counters live in an UNLOGGED table.
 */
export async function consumeRateLimit(
  db: Database,
  rule: RateLimitRule,
  subject: string,
  now = new Date(),
): Promise<RateLimitResult> {
  const windowMs = rule.windowSeconds * 1000;
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const [row] = await db
    .insert(requestRateLimits)
    .values({ key: `${rule.name}:${subject}`, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [requestRateLimits.tenantId, requestRateLimits.key, requestRateLimits.windowStart],
      set: { count: sql`${requestRateLimits.count} + 1` },
    })
    .returning({ count: requestRateLimits.count });

  if ((row?.count ?? 0) <= rule.limit) return { allowed: true };
  const retryAfterMs = windowStart.getTime() + windowMs - now.getTime();
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
}

/** Drops counters from finished windows (run by the worker). */
export async function pruneRateLimits(db: Database, now = new Date()): Promise<void> {
  await db
    .delete(requestRateLimits)
    .where(lt(requestRateLimits.windowStart, new Date(now.getTime() - 24 * 60 * 60 * 1000)));
}
