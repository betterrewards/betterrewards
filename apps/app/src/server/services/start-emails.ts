import { createHmac } from "node:crypto";
import {
  and,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  exists,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type ChannelKind, detectChannelKind, type PartnerChannel } from "../../lib/onboarding";
import { discountMonths, type ReferralDiscount } from "../../lib/referral-discount";
import { secretCandidates, type SecretList, constantTimeEqual } from "../crypto";
import type { Database } from "../db/index";
import { clickDaily, partners, programs, referrals, settings } from "../db/schema/index";
import { type JobSender, QUEUES, sendJobs } from "../queue";
import type { typicalPrice } from "./typical-price";
import type { EffectiveTerms } from "./terms";

// Emails for partners who were welcomed but whose link brings nobody: how to start, a few
// days in, then one question about what is in the way. At most these two, each once. Whether one
// is due is decided by a sweep and again when it is sent: a start in between cancels it.

export type StartEmail = "partner_start" | "partner_check_in";

const DAY_MS = 24 * 60 * 60 * 1000;
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

/**
 * Days after the welcome email. After `until` it is too late: switching the emails on, or an
 * outage, does not reach back to everyone who ever joined.
 */
const DUE = {
  partner_start: { from: 3, until: 7 },
  partner_check_in: { from: 10, until: 17 },
} as const;
/**
 * Fewer visits than this are no start: partners open their own link to try it, and a visit does
 * not say whose it was.
 */
const STARTED_VISITS = 3;
/** However late the first one went out, the second leaves time to act on it. */
const DAYS_BETWEEN = 5;

const sentAt = {
  partner_start: partners.startEmailAt,
  partner_check_in: partners.checkInEmailAt,
} as const;

function due(db: Database, email: StartEmail, now: Date) {
  const { from, until } = DUE[email];
  const sameAddress = alias(partners, "same_address");
  const checkIn = email === "partner_check_in";
  return and(
    eq(partners.status, "approved"),
    isNull(partners.leftAt),
    isNull(sentAt[email]),
    lte(partners.welcomedAt, daysBefore(now, from)),
    gt(partners.welcomedAt, daysBefore(now, until)),
    checkIn ? lte(partners.startEmailAt, daysBefore(now, DAYS_BETWEEN)) : undefined,
    exists(
      db
        .select({ one: sql`1` })
        .from(programs)
        .where(
          and(
            eq(programs.id, partners.programId),
            eq(programs.status, "active"),
            or(isNull(programs.endsAt), gt(programs.endsAt, now)),
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(settings)
        .where(
          and(
            eq(settings.startEmails, true),
            // The second one asks for an answer: someone has to get it.
            checkIn
              ? and(isNotNull(settings.contactEmail), ne(settings.contactEmail, ""))
              : sql`true`,
            // "No visitors yet" has to be true: visits are known to be counted here.
            or(
              isNotNull(settings.installVerifiedAt),
              isNotNull(settings.trackingDomainVerifiedAt),
              exists(
                db
                  .select({ one: sql`1` })
                  .from(clickDaily)
                  .where(or(gt(clickDaily.visits, 0), gt(clickDaily.codeEntries, 0))),
              ),
            ),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(clickDaily)
        .where(eq(clickDaily.partnerId, partners.id))
        .having(
          or(
            gte(sql`sum(${clickDaily.visits})`, STARTED_VISITS),
            gt(sql`sum(${clickDaily.codeEntries})`, 0),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(referrals)
        .where(eq(referrals.partnerId, partners.id)),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(sameAddress)
        .where(
          and(
            sql`lower(${sameAddress.email}) = lower(${partners.email})`,
            isNotNull(sameAddress.startEmailsStoppedAt),
          ),
        ),
    ),
  );
}

/** Scheduled: queues the start emails that are due. Returns how many. */
export async function queueStartEmails(db: Database, jobs: JobSender, now: Date): Promise<number> {
  let queued = 0;
  for (const type of ["partner_start", "partner_check_in"] as const) {
    const rows = await db
      .select({ id: partners.id })
      .from(partners)
      .where(due(db, type, now));
    await sendJobs(
      jobs,
      QUEUES.notification,
      rows.map(({ id }) => ({
        data: { type, partnerId: id },
        singletonKey: `${type}:${id}`,
      })),
    );
    queued += rows.length;
  }
  return queued;
}

/** What only these emails are about is no change for those who read partners through the API. */
const sameUpdatedAt = { updatedAt: sql`${partners.updatedAt}` };

/**
 * Sends one start email if it is still due. It is taken before it is sent, so it cannot go out
 * twice, and given back when sending fails, so the job's retry finds it due again.
 */
export async function sendStartEmail(
  db: Database,
  email: StartEmail,
  partnerId: string,
  send: () => Promise<void>,
  now = new Date(),
): Promise<number> {
  const mark = (value: Date | null) =>
    email === "partner_start" ? { startEmailAt: value } : { checkInEmailAt: value };
  const taken = await db
    .update(partners)
    .set({ ...mark(now), ...sameUpdatedAt })
    .where(and(eq(partners.id, partnerId), due(db, email, now)))
    .returning({ id: partners.id });
  if (taken.length === 0) return 0;
  try {
    await send();
  } catch (error) {
    await db
      .update(partners)
      .set({ ...mark(null), ...sameUpdatedAt })
      .where(eq(partners.id, partnerId));
    throw error;
  }
  return 1;
}

/** Notes the first welcome email: the start emails count from it. */
export async function noteWelcome(db: Database, partnerId: string, now = new Date()) {
  await db
    .update(partners)
    .set({ welcomedAt: now, ...sameUpdatedAt })
    .where(and(eq(partners.id, partnerId), isNull(partners.welcomedAt)));
}

// ───────────────────────────── Stopping them ─────────────────────────────

const stopToken = (secret: string, partnerId: string) =>
  createHmac("sha256", secret)
    .update(`betterrewards:stop-start-emails:${partnerId}`)
    .digest("base64url");

export const STOP_EMAILS_PATH = "/emails/stop";

/** The link in the email: whoever has it can stop these emails, and nothing else. */
export function stopEmailsUrl(appUrl: string, secret: string, partnerId: string): string {
  const url = new URL(STOP_EMAILS_PATH, appUrl);
  url.searchParams.set("p", partnerId);
  url.searchParams.set("t", stopToken(secret, partnerId));
  return url.toString();
}

export type StopLink = { p: string; t: string };

/** The membership a stop link is for; null when the link is not one of ours. */
export async function readStopLink(db: Database, secrets: SecretList, link: StopLink) {
  if (!secretCandidates(secrets).some((s) => constantTimeEqual(stopToken(s, link.p), link.t))) {
    return null;
  }
  const [row] = await db
    .select({ stoppedAt: partners.startEmailsStoppedAt })
    .from(partners)
    .where(eq(partners.id, link.p));
  return row ? { stopped: row.stoppedAt !== null } : null;
}

/** Stops the start emails for the link's address. False when the link is not one of ours. */
export async function stopStartEmails(
  db: Database,
  secrets: SecretList,
  link: StopLink,
  now = new Date(),
): Promise<boolean> {
  const found = await readStopLink(db, secrets, link);
  if (!found) return false;
  if (!found.stopped) {
    await db
      .update(partners)
      .set({ startEmailsStoppedAt: now, ...sameUpdatedAt })
      .where(eq(partners.id, link.p));
  }
  return true;
}

// ───────────────────────────── What they say ─────────────────────────────

/** What one customer brings in, in minor units. */
export type CustomerEarnings = {
  amount: number;
  currency: string;
  /** What `amount` is for: everything one monthly customer can bring, or a single payment. */
  per: "customer" | "payment";
  /** The price it is counted with; null for a flat commission. */
  price: number | null;
};

/**
 * What one customer can earn the partner, counted on a typical web price after the customer's
 * discount. Null when that cannot be said, e.g. a percentage without known prices.
 */
export function customerEarnings(
  terms: Pick<EffectiveTerms, "rate" | "duration">,
  price: ReturnType<typeof typicalPrice>,
  discount: ReferralDiscount | null,
): CustomerEarnings | null {
  const { rate, duration } = terms;
  if (rate.type === "flat") {
    return {
      amount: rate.amount,
      currency: rate.currency,
      per: duration.kind === "first_payment" ? "customer" : "payment",
      price: null,
    };
  }
  if (!price || rate.bps === 0) return null;
  const share = (price.amount * rate.bps) / 10_000;
  const kept = 1 - (discount?.percentOff ?? 0) / 100;
  const result = { currency: price.currency, price: price.amount };
  if (price.monthly && duration.kind === "fixed_months") {
    const discounted = Math.min(duration.months, discount ? discountMonths(discount) : 0);
    const payments = discounted * kept + (duration.months - discounted);
    return { ...result, amount: Math.floor(share * payments + 1e-6), per: "customer" };
  }
  return {
    ...result,
    amount: Math.floor(share * kept + 1e-6),
    per: duration.kind === "first_payment" ? "customer" : "payment",
  };
}

/** Somewhere a partner publishes, as the tips in the email tell them apart. */
export type PromotionPlace = {
  kind:
    | "page"
    | "newsletter"
    | "video"
    | "bio"
    | "post"
    | "podcast"
    | "community"
    | "article"
    | "code";
  /** The site's host; null where the platform's name says it. */
  host: string | null;
  channel: ChannelKind;
};

const PLACE_KINDS: Record<ChannelKind, PromotionPlace["kind"]> = {
  youtube: "video",
  bilibili: "video",
  x: "post",
  linkedin: "post",
  weibo: "post",
  zhihu: "post",
  newsletter: "newsletter",
  blog: "page",
  other: "page",
  tiktok: "bio",
  instagram: "bio",
  podcast: "podcast",
  community: "community",
  wechat: "article",
  // Links in posts do not open there: only a code gets through.
  xiaohongshu: "code",
  douyin: "code",
  wechat_channels: "code",
};

function hostOf(url: string): string | null {
  try {
    return new URL(url.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Where this partner can put their link, from what they told when they joined: at most `max`. */
export function promotionPlaces(
  profile: { websiteUrl: string | null; channels: readonly PartnerChannel[] } | null,
  hasCode: boolean,
  max = 2,
): PromotionPlace[] {
  const entries = [
    ...(profile?.websiteUrl ? [{ kind: "other" as const, url: profile.websiteUrl }] : []),
    ...(profile?.channels ?? []),
  ];
  const places = new Map<string, PromotionPlace>();
  for (const entry of entries) {
    const channel = entry.kind === "other" ? (detectChannelKind(entry.url) ?? "other") : entry.kind;
    const kind = PLACE_KINDS[channel];
    const host = kind === "page" ? hostOf(entry.url) : null;
    if ((kind === "page" && !host) || (kind === "code" && !hasCode)) continue;
    const key = host ?? channel;
    if (!places.has(key)) places.set(key, { kind, host, channel });
  }
  return [...places.values()].slice(0, max);
}
