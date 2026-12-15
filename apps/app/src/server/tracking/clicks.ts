import { CLICK_DAYS_PARAM, CLICK_PARAM, FIRST_CLICK_PARAM, VIA_PARAM } from "@betterrewards/sdk";
import { createHmac } from "node:crypto";
import { createClickId, isProgramOpen } from "@betterrewards/core";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { isbot } from "isbot";
import type { Database } from "../db/index";
import { createPostgresAnalyticsStore } from "../analytics/postgres-store";
import {
  clicks,
  partners,
  programStoreOffers,
  programs,
  promotionCodes,
  referralCodes,
  storeProducts,
} from "../db/schema/index";

/** Codes are case-insensitive and stored lowercase. */
export function normalizeCode(code: string): string | null {
  const value = code.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{1,62}$/.test(value) ? value : null;
}

const CHANNEL_PARAM = "br_ch";

/** The partner's own tag from a link (`br_ch`): lowercase letters, digits, `-` and `_`. */
export function normalizeChannel(value: string | null | undefined): string | null {
  const channel = value?.trim().toLowerCase();
  return channel && /^[a-z0-9_-]{1,40}$/.test(channel) ? channel : null;
}

export function channelFromUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return normalizeChannel(new URL(value).searchParams.get(CHANNEL_PARAM));
  } catch {
    return null;
  }
}

/** A real browser always sends a User-Agent; none at all is treated as a bot. */
export function isLikelyBot(userAgent: string | null): boolean {
  return !userAgent || isbot(userAgent);
}

/** Keyed hash so raw IPs are never stored; the key is derived from AUTH_SECRET. */
export function hashIp(ip: string, authSecret: string): string {
  const key = createHmac("sha256", authSecret).update("betterrewards:ip-hash").digest();
  return createHmac("sha256", key).update(ip).digest("hex").slice(0, 32);
}

function safeUrl(value: string | null | undefined, maxLength = 2048): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString().slice(0, maxLength);
  } catch {
    return null;
  }
}

export type ActiveCode = {
  code: string;
  partnerId: string;
  programId: string;
  /** The partner's display name (public, shown on the app link page). */
  partnerName: string;
  destinationUrl: string;
  /** The cookie lasts this long, matching the program's attribution window. */
  attributionWindowDays: number;
  attributionModel: "last_click" | "first_click";
  /** Short links send phone visitors to the owner's app once it is set up. */
  appLinks: boolean;
};

const programOpenAt = (now: Date) =>
  and(eq(programs.status, "active"), or(isNull(programs.endsAt), gt(programs.endsAt, now)));

/** A referral code that may produce clicks: code enabled, partner approved, program open. */
export async function findActiveCode(
  db: Database,
  rawCode: string,
  now = new Date(),
): Promise<ActiveCode | null> {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const [row] = await db
    .select({
      code: referralCodes.code,
      partnerId: referralCodes.partnerId,
      programId: programs.id,
      partnerName: partners.name,
      destinationUrl: programs.destinationUrl,
      attributionWindowDays: programs.attributionWindowDays,
      attributionModel: programs.attributionModel,
      appLinks: programs.appLinks,
    })
    .from(referralCodes)
    .innerJoin(partners, eq(partners.id, referralCodes.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        eq(referralCodes.code, code),
        isNull(referralCodes.disabledAt),
        eq(partners.status, "approved"),
        programOpenAt(now),
      ),
    );
  return row ?? null;
}

/** The program name when a code is valid but its program has ended (for the ended page). */
export async function closedProgramForCode(
  db: Database,
  rawCode: string,
  now = new Date(),
): Promise<string | null> {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const [row] = await db
    .select({
      name: programs.name,
      status: programs.status,
      endsAt: programs.endsAt,
    })
    .from(referralCodes)
    .innerJoin(partners, eq(partners.id, referralCodes.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(and(eq(referralCodes.code, code), isNull(referralCodes.disabledAt)));
  if (!row || isProgramOpen({ status: row.status, endsAt: row.endsAt }, now)) return null;
  return row.name;
}

/** Records a link click through the AnalyticsStore (counted in conversion funnel metrics). */
export async function recordClick(
  db: Database,
  input: {
    code: ActiveCode;
    source: "snippet" | "short_link";
    landingUrl?: string | null;
    referrer?: string | null;
    channel?: string | null;
    userAgent: string | null;
    ip: string;
    country?: string | null;
    authSecret: string;
    /** When the click happened; defaults to when it is recorded (tests pin it). */
    occurredAt?: Date;
  },
): Promise<string> {
  const id = createClickId();
  await createPostgresAnalyticsStore(db).recordClick({
    clickId: id,
    partnerId: input.code.partnerId,
    code: input.code.code,
    source: input.source,
    landingUrl: safeUrl(input.landingUrl),
    referrer: safeUrl(input.referrer),
    channel: input.channel ?? channelFromUrl(input.landingUrl),
    country: input.country && /^[A-Z]{2}$/.test(input.country) ? input.country : null,
    isBot: isLikelyBot(input.userAgent),
    ipHash: input.ip === "unknown" ? null : hashIp(input.ip, input.authSecret),
    occurredAt: input.occurredAt ?? new Date(),
  });
  return id;
}

/**
 * Exchanges a partner / coupon code for a server-timestamped attribution id (`source: "code"`).
 * Stored in `clicks` so attribution windows, mobile account bindings, and offer signing work
 * identically, while excluded from link click / visit conversion funnel analytics.
 */
export async function recordCodeAttribution(
  db: Database,
  input: {
    code: ActiveCode;
    ip: string;
    country?: string | null;
    authSecret: string;
    occurredAt?: Date;
  },
): Promise<string> {
  const id = createClickId();
  await createPostgresAnalyticsStore(db).recordClick({
    clickId: id,
    partnerId: input.code.partnerId,
    code: input.code.code,
    source: "code",
    landingUrl: null,
    referrer: null,
    channel: null,
    country: input.country && /^[A-Z]{2}$/.test(input.country) ? input.country : null,
    isBot: false,
    ipHash: input.ip === "unknown" ? null : hashIp(input.ip, input.authSecret),
    occurredAt: input.occurredAt ?? new Date(),
  });
  return id;
}

/** The partner's active Stripe promotion code for a click, for pre-applying it at checkout. */
export async function promotionCodeForClick(
  db: Database,
  clickId: string,
  now = new Date(),
): Promise<{ code: string; id: string } | null> {
  const [row] = await db
    .select({ code: promotionCodes.code, id: promotionCodes.externalId })
    .from(clicks)
    .innerJoin(partners, eq(partners.id, clicks.partnerId))
    .innerJoin(
      promotionCodes,
      and(
        eq(promotionCodes.partnerId, partners.id),
        eq(promotionCodes.programId, partners.programId),
        eq(promotionCodes.active, true),
      ),
    )
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(and(eq(clicks.id, clickId), eq(partners.status, "approved"), programOpenAt(now)))
    .limit(1);
  return row ?? null;
}

export type ClickReferral = {
  partner: { name: string };
  discount: {
    percentOff: number;
    duration: "once" | "forever" | "repeating";
    months: number | null;
  } | null;
  promotionCode: { code: string; id: string } | null;
  mobileOffers: {
    /**
     * The App Store product to sell referred customers: the one product with the program's
     * introductory offer, or the owner's manual setting. With several, use `appStore`.
     */
    appStoreOfferId: string | null;
    /** The Google Play offer for referred customers; with several base plans, use `googlePlay`. */
    googlePlayOfferId: string | null;
    /** Per App Store product: the referral product whose introductory offer has the discount. */
    appStore: { productId: string; referralProductId: string }[];
    /** Per Google Play base plan: the developer-determined offer with the discount. */
    googlePlay: { productId: string; basePlanId: string; offerId: string }[];
  };
};

const single = <T>(items: T[]) => (items.length === 1 ? items[0] : undefined);

/** The store offers the instance has live for a program, per product. */
export async function liveStoreOffers(
  db: Database,
  programId: string,
): Promise<Pick<ClickReferral["mobileOffers"], "appStore" | "googlePlay">> {
  const rows = await db
    .select({
      provider: programStoreOffers.provider,
      productId: storeProducts.productId,
      basePlanId: storeProducts.basePlanId,
      targetProductId: programStoreOffers.targetProductId,
      offerId: programStoreOffers.externalOfferId,
    })
    .from(programStoreOffers)
    .innerJoin(storeProducts, eq(storeProducts.id, programStoreOffers.storeProductId))
    .where(
      and(eq(programStoreOffers.programId, programId), eq(programStoreOffers.status, "active")),
    );
  return {
    appStore: rows.flatMap((row) =>
      row.provider === "app_store" && row.targetProductId
        ? [{ productId: row.productId, referralProductId: row.targetProductId }]
        : [],
    ),
    googlePlay: rows.flatMap((row) =>
      row.provider === "google_play" && row.offerId
        ? [{ productId: row.productId, basePlanId: row.basePlanId, offerId: row.offerId }]
        : [],
    ),
  };
}

/**
 * Public facts about a click's referral, for "Alice gave you 20% off" banners: the partner's
 * display name and the program's customer discount. Nothing private (no email or payout data);
 * only while the partner is approved and the program open.
 */
export async function referralForClick(
  db: Database,
  clickId: string,
  now = new Date(),
): Promise<ClickReferral | null> {
  const [row] = await db
    .select({
      programId: programs.id,
      name: partners.name,
      discountBps: programs.discountBps,
      couponDuration: programs.couponDuration,
      couponDurationMonths: programs.couponDurationMonths,
      appStoreOfferId: programs.appStoreOfferId,
      googlePlayOfferId: programs.googlePlayOfferId,
    })
    .from(clicks)
    .innerJoin(partners, eq(partners.id, clicks.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(and(eq(clicks.id, clickId), eq(partners.status, "approved"), programOpenAt(now)))
    .limit(1);
  if (!row) return null;
  const live = await liveStoreOffers(db, row.programId);
  return {
    partner: { name: row.name },
    discount:
      row.discountBps && row.couponDuration
        ? {
            percentOff: row.discountBps / 100,
            duration: row.couponDuration,
            months: row.couponDurationMonths,
          }
        : null,
    promotionCode: await promotionCodeForClick(db, clickId, now),
    mobileOffers: {
      appStoreOfferId: row.appStoreOfferId ?? single(live.appStore)?.referralProductId ?? null,
      googlePlayOfferId: row.googlePlayOfferId ?? single(live.googlePlay)?.offerId ?? null,
      appStore: live.appStore,
      googlePlay: live.googlePlay,
    },
  };
}

/**
 * The program's destination for a short-link redirect: ?via=<code>&betterrewards_referral=<id>, plus how long
 * the snippet keeps the cookie and whether an earlier click wins.
 */
export function redirectTarget(code: ActiveCode, clickId: string): string {
  const url = new URL(code.destinationUrl);
  for (const [name, value] of clickParams(code, clickId)) url.searchParams.set(name, value);
  return url.toString();
}

/**
 * What a recorded click hands on, to the snippet or the app: the code, the click id, how long
 * to keep it, and whether an earlier click wins.
 */
export function clickParams(code: ActiveCode, clickId: string): URLSearchParams {
  const params = new URLSearchParams();
  params.set(VIA_PARAM, code.code);
  params.set(CLICK_PARAM, clickId);
  params.set(CLICK_DAYS_PARAM, String(code.attributionWindowDays));
  if (code.attributionModel === "first_click") params.set(FIRST_CLICK_PARAM, "1");
  return params;
}
