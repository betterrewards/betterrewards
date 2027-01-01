import { expectedPayoutDate, formatMinorUnits, isProgramOpen } from "@betterrewards/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import {
  commissionEntries,
  partnerProfiles,
  partners,
  payeeDetails,
  payoutItems,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  users,
} from "../db/schema/index";
import { brandEmail } from "../email/brand";
import type { Mailer } from "../email/mailer";
import type { Locale } from "../../i18n/messages";
import { fillMaterialText } from "../../lib/materials";
import { describeDiscount, type ReferralDiscount } from "../../lib/referral-discount";
import {
  commissionEarnedEmail,
  commissionReversedEmail,
  commissionsApprovedEmail,
  partnerAppliedEmail,
  partnerApprovedEmail,
  partnerCheckInEmail,
  partnerInvitedEmail,
  partnerRejectedEmail,
  partnerStartEmail,
  payeeChangedEmail,
  payoutBatchReadyEmail,
  payoutFailedEmail,
  payoutMethodNeededEmail,
  payoutPaidEmail,
  programEndedEmail,
} from "../email/templates";
import { partnerShortLink, partnerViaLink } from "../../lib/links";
import { getBranding } from "./branding";
import { programDiscountLive } from "./discount-live";
import { listOfferedMaterials } from "./materials";
import { readPublicPriceContext, typicalPrice } from "./typical-price";
import {
  customerEarnings,
  noteWelcome,
  promotionPlaces,
  sendStartEmail,
  stopEmailsUrl,
} from "./start-emails";
import { durationColumns, effectiveTerms, rateColumns } from "./terms";
import { liveTrackingDomain } from "./tracking-domain";

// Notification emails, queued by request handlers and sent by the worker (QUEUES.notification),
// so a slow or failing mail server never blocks a request and sends are retried.

export const notificationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("partner_applied"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_approved"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_start"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_check_in"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_rejected"), partnerId: z.string() }),
  z.object({ type: z.literal("program_ended"), partnerId: z.string() }),
  z.object({
    type: z.literal("partner_invited"),
    programId: z.string(),
    email: z.email(),
    name: z.string().nullable(),
    /** The inviter's language: the invitee has no account yet. */
    locale: z.enum(["en", "zh"]).optional(),
  }),
  z.object({ type: z.literal("commission_earned"), entryId: z.string() }),
  z.object({
    type: z.literal("commission_reversed"),
    entryId: z.string(),
    reason: z.enum(["refund", "dispute"]).default("refund"),
  }),
  z.object({
    type: z.literal("commissions_approved"),
    partnerId: z.string(),
    count: z.number().int().positive(),
  }),
  z.object({ type: z.literal("payout_failed"), payoutId: z.string() }),
  z.object({
    type: z.literal("payout_method_needed"),
    partnerId: z.string(),
    currency: z.string(),
    amount: z.number().int().positive(),
  }),
  z.object({ type: z.literal("payout_batch_ready"), batchId: z.string() }),
  z.object({ type: z.literal("payout_paid"), payoutId: z.string() }),
  z.object({ type: z.literal("payee_changed"), userId: z.string() }),
]);

export type Notification = z.infer<typeof notificationSchema>;

/** Set when a notification for several people is queued again for those it did not reach. */
const retrySchema = z.object({ only: z.array(z.string()).optional() });

/** Some of the recipients have the email: only the others may be sent it again. */
export class PartlySentError extends Error {
  constructor(
    readonly missed: string[],
    options: ErrorOptions,
  ) {
    super(`The email did not reach ${missed.length} of its recipients`, options);
    this.name = "PartlySentError";
  }
}

/** One recipient failing does not keep the email from the next. Returns how many were sent. */
async function sendToEach<R extends { email: string }>(
  recipients: readonly R[],
  send: (recipient: R) => Promise<unknown>,
): Promise<number> {
  const missed: string[] = [];
  let failure: unknown;
  for (const recipient of recipients) {
    try {
      await send(recipient);
    } catch (error) {
      missed.push(recipient.email);
      failure = error;
    }
  }
  if (missed.length === 0) return recipients.length;
  // It reached nobody: the whole notification can simply be tried again.
  if (missed.length === recipients.length) throw failure;
  throw new PartlySentError(missed, { cause: failure });
}

/** Sent to the owner and admins; every other notification goes to a partner. */
const STAFF_NOTIFICATIONS: ReadonlySet<Notification["type"]> = new Set([
  "partner_applied",
  "payout_batch_ready",
]);

export type NotifyDeps = {
  db: Database;
  mailer: Mailer;
  appUrl: string;
  /** Signs the link that stops the start emails; without it they are not sent. */
  authSecret?: string;
  /** TRACKING_DOMAIN, where set; the domain saved in the console is read with the settings. */
  trackingDomain?: string;
  /** False hides "Powered by" in every email (POWERED_BY=false). */
  poweredBy?: boolean;
  /**
   * Whether customers buy in a mobile app (see `sellsInApp`). Passed in, because the billing
   * connectors themselves queue notifications.
   */
  sellsInApp?: () => Promise<boolean>;
};

const asLocale = (value: string | null | undefined): Locale | null =>
  value === "zh" || value === "en" ? value : null;

/** The owner's language: what the instance speaks to someone whose own language is unknown. */
export async function instanceLocale(db: Database): Promise<Locale> {
  const [owner] = await db
    .select({ locale: users.locale })
    .from(users)
    .where(eq(users.role, "owner"))
    .limit(1);
  return asLocale(owner?.locale) ?? "en";
}

/**
 * The language a partner last used the app in (by account, else by email), else the one they
 * applied in, else the instance's.
 */
async function partnerLocale(
  db: Database,
  partner: { userId: string | null; email: string; locale: string | null },
): Promise<Locale> {
  const [row] = await db
    .select({ locale: users.locale })
    .from(users)
    .where(
      partner.userId
        ? eq(users.id, partner.userId)
        : sql`lower(${users.email}) = ${partner.email.toLowerCase()}`,
    )
    .limit(1);
  return asLocale(row?.locale) ?? asLocale(partner.locale) ?? (await instanceLocale(db));
}

async function staffRecipients(db: Database): Promise<{ email: string; locale: Locale }[]> {
  const [rows, fallback] = await Promise.all([
    db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(inArray(users.role, ["owner", "admin"])),
    instanceLocale(db),
  ]);
  return rows.map((row) => ({ email: row.email, locale: asLocale(row.locale) ?? fallback }));
}

type TermsRow = {
  rateType: "percent" | "flat";
  rateBps: number | null;
  rateAmount: number | null;
  rateCurrency: string | null;
  durationKind: "first_payment" | "fixed_months" | "lifetime";
  durationMonths: number | null;
};

/** "20% · 12 months" / "20% · 12 个月", "$50.00 · first payment" / "US$50.00 · 仅首次付款". */
export function termsText(program: TermsRow, locale: Locale): string {
  const zh = locale === "zh";
  const rate =
    program.rateType === "percent"
      ? `${(program.rateBps ?? 0) / 100}%`
      : money(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale);
  const duration =
    program.durationKind === "first_payment"
      ? zh
        ? "仅首次付款"
        : "first payment"
      : program.durationKind === "fixed_months"
        ? zh
          ? `${program.durationMonths} 个月`
          : `${program.durationMonths} months`
        : zh
          ? "每一笔付款"
          : "every payment";
  return `${rate} · ${duration}`;
}

async function membership(db: Database, partnerId: string) {
  const [row] = await db
    .select({
      partner: partners,
      programName: programs.name,
      program: {
        status: programs.status,
        endsAt: programs.endsAt,
        destinationUrl: programs.destinationUrl,
        discountBps: programs.discountBps,
        rateType: programs.rateType,
        rateBps: programs.rateBps,
        rateAmount: programs.rateAmount,
        rateCurrency: programs.rateCurrency,
        durationKind: programs.durationKind,
        durationMonths: programs.durationMonths,
      },
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  return row ?? null;
}

/** "$120.00", "€35.50" / "US$120.00", as the portal shows money in the recipient's language. */
const money = (amount: number, currency: string, locale: Locale = "en") => {
  try {
    return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US", {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(Number(formatMinorUnits(amount, currency)));
  } catch {
    return `${formatMinorUnits(amount, currency)} ${currency.toUpperCase()}`;
  }
};

/** The partner's links and codes, so the welcome email is enough to start. */
async function startingKit(
  db: Database,
  partnerId: string,
  program: { destinationUrl: string; discountBps: number | null },
  trackingDomain?: string,
  sellsInApp?: () => Promise<boolean>,
) {
  const [[code], [promo], [config], codeInApp] = await Promise.all([
    db
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(and(eq(referralCodes.partnerId, partnerId), sql`${referralCodes.disabledAt} is null`))
      .limit(1),
    db
      .select({ code: promotionCodes.code, origin: promotionCodes.origin })
      .from(promotionCodes)
      .where(and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.active, true)))
      .limit(1),
    db
      .select({
        shortLinkTemplate: settings.shortLinkTemplate,
        trackingDomain: settings.trackingDomain,
        trackingDomainVerifiedAt: settings.trackingDomainVerifiedAt,
      })
      .from(settings)
      .limit(1),
    sellsInApp?.() ?? false,
  ]);
  let referralLink: string | null = null;
  let shortLink: string | null = null;
  if (code) {
    referralLink = partnerViaLink(program.destinationUrl, code.code);
    shortLink = partnerShortLink(
      {
        template: config?.shortLinkTemplate ?? null,
        trackingDomain: liveTrackingDomain({ TRACKING_DOMAIN: trackingDomain }, config),
      },
      code.code,
    );
  }
  return {
    referralLink,
    shortLink,
    promotionCode: promo?.code ?? null,
    // A code the owner made themselves takes off whatever they set on it.
    discountPercent:
      promo?.origin === "created" && program.discountBps ? program.discountBps / 100 : null,
    // Sold on the web only, the code can be typed nowhere: the link carries it.
    referralCode: codeInApp ? (code?.code ?? null) : null,
  };
}

/** Longer texts are for the portal, where they can be copied with one click. */
const COPY_MAX = 600;

/**
 * What the start email tells about this product and this partner, all of it from what the owner
 * and the partner already entered: nothing is made up, and what is missing is left out.
 */
async function startFacts(
  db: Database,
  partner: typeof partners.$inferSelect,
  kit: Awaited<ReturnType<typeof startingKit>>,
  brand: { name: string; tagline: string | null },
  locale: Locale,
) {
  const zh = locale === "zh";
  const [terms, [program], [config], [profile], priceContext] = await Promise.all([
    effectiveTerms(db, [partner.id]).then((all) => all.get(partner.id)),
    db.select().from(programs).where(eq(programs.id, partner.programId)),
    db.select({ payoutDay: settings.payoutDay, minimums: settings.payoutMinimums }).from(settings),
    partner.userId
      ? db
          .select({ websiteUrl: partnerProfiles.websiteUrl, channels: partnerProfiles.channels })
          .from(partnerProfiles)
          .where(eq(partnerProfiles.userId, partner.userId))
      : Promise.resolve([]),
    readPublicPriceContext(db),
  ]);
  if (!terms || !program) throw new Error(`Partner ${partner.id} has no program terms`);
  const discount: ReferralDiscount | null =
    program.discountBps && program.couponDuration && (await programDiscountLive(db, program))
      ? {
          percentOff: program.discountBps / 100,
          duration: program.couponDuration,
          months: program.couponDurationMonths,
        }
      : null;
  const shownTerms = termsText(
    { ...rateColumns(terms.rate), ...durationColumns(terms.duration) },
    locale,
  );

  const price = typicalPrice(
    priceContext.prices,
    priceContext.eligibleByProgram.get(program.id) ?? [],
  );
  const earned = customerEarnings(terms, price, discount);
  const earnedPrice = earned?.price ? money(earned.price, earned.currency, locale) : null;
  const perMonth = price?.monthly ? (zh ? "/月" : " a month") : "";
  const afterDiscount = discount
    ? zh
      ? `，已扣除给客户的 ${discount.percentOff}% 折扣`
      : ` after their ${discount.percentOff}% discount`
    : "";
  const percent = terms.rate.type === "percent" ? `${terms.rate.bps / 100}%` : "";
  const { duration } = terms;
  const share =
    duration.kind === "first_payment"
      ? zh
        ? `首次付款的 ${percent}`
        : `${percent} of their first payment`
      : duration.kind === "fixed_months"
        ? zh
          ? `${duration.months} 个月内每笔付款的 ${percent}`
          : `${percent} of each payment for ${duration.months} months`
        : zh
          ? `每笔付款的 ${percent}`
          : `${percent} of every payment`;
  const earnings = earned && {
    label: zh
      ? earned.per === "customer"
        ? "一位客户最多能给你带来"
        : "客户每付一次款，你能得到约"
      : earned.per === "customer"
        ? "One customer can earn you up to"
        : "Each payment of a customer earns you about",
    value: money(earned.amount, earned.currency, locale),
    note: earnedPrice
      ? zh
        ? `${share}，按 ${earnedPrice}${perMonth}的价格计算${afterDiscount}。`
        : `${share}, on a price of ${earnedPrice}${perMonth}${afterDiscount}.`
      : shownTerms,
  };

  const link = kit.shortLink ?? kit.referralLink;
  const code = kit.promotionCode ?? kit.referralCode;
  const materials = await listOfferedMaterials(db, program.id, program.destinationUrl);
  // The owner's own words first, as long as they bring people to this partner's link or code.
  const written = materials
    .flatMap(({ body }) => (body && /\{link\}|\{code\}/.test(body) ? [body] : []))
    .map((body) => fillMaterialText(body, { link, code }))
    .find((text) => text.length <= COPY_MAX && !/\{link\}|\{code\}/.test(text));
  const product = brand.name.trim() || program.name;
  const tagline = brand.tagline?.trim();
  const offer = discount && describeDiscount(discount, locale);
  const composed =
    tagline && link
      ? zh
        ? `${product}：${tagline}\n${offer ? `用我的链接，${offer}` : "我的推广链接"}：${link}`
        : `${product}: ${tagline}\n${offer ? `${offer} with my link` : "My partner link"}: ${link}`
      : null;

  // In the currency of the earnings; without them, only when there is no choice to get wrong.
  const minimums = Object.entries(config?.minimums ?? {}).filter(([, amount]) => amount > 0);
  const minimum =
    minimums.find(([currency]) => currency === earned?.currency) ??
    (!earned && minimums.length === 1 ? minimums[0] : undefined);
  const least = minimum && money(minimum[1], minimum[0], locale);
  const conditions = zh
    ? [
        ...(terms.holdDays > 0 ? [`满 ${terms.holdDays} 天`] : []),
        ...(least ? [`累计达到 ${least}`] : []),
      ]
    : [
        ...(terms.holdDays > 0 ? [`are ${terms.holdDays} days old`] : []),
        ...(least ? [`come to ${least}`] : []),
      ];
  const monthly = Boolean(config?.payoutDay);
  const payout =
    conditions.length === 0 && !monthly
      ? null
      : zh
        ? `佣金${conditions.length > 0 ? `${conditions.join("、")} 后，` : ""}${monthly ? "每月" : ""}打款。`
        : `Commissions are paid out${monthly ? " every month" : ""}${conditions.length > 0 ? `${monthly ? "," : ""} once they ${conditions.join(" and ")}` : ""}.`;

  return {
    terms: shownTerms,
    earnings,
    places: promotionPlaces(profile ?? null, code !== null),
    copy: written ?? composed,
    payout,
    hasMaterials: materials.length > 0,
  };
}

/** Returns how many emails were sent. */
export async function sendNotification(deps: NotifyDeps, raw: unknown): Promise<number> {
  const notification = notificationSchema.parse(raw);
  const { only } = retrySchema.parse(raw);
  const staff = async () =>
    (await staffRecipients(deps.db)).filter(({ email }) => !only || only.includes(email));
  const url = (path: string) => new URL(path, deps.appUrl).toString();
  // Every email carries the company's name and logo and comes from the company.
  const { contactEmail, ...brand } = await getBranding(deps.db);
  const mailer: Mailer = {
    send: (message) =>
      deps.mailer.send(
        brandEmail(message, {
          ...brand,
          poweredBy: deps.poweredBy,
          // Partners can answer; the team would only write to itself.
          contactEmail: STAFF_NOTIFICATIONS.has(notification.type) ? null : contactEmail,
        }),
      ),
  };
  switch (notification.type) {
    case "partner_applied": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "pending") return 0;
      return sendToEach(await staff(), ({ email: to, locale }) =>
        mailer.send(
          partnerAppliedEmail({
            to,
            partnerName: row.partner.name,
            programName: row.programName,
            url: url(`/admin/partners/${row.partner.id}`),
            locale,
          }),
        ),
      );
    }
    case "partner_approved": {
      const row = await membership(deps.db, notification.partnerId);
      // A reinstated partner of a closed program gets no welcome to a program that ended.
      if (!row || row.partner.status !== "approved" || !isProgramOpen(row.program, new Date())) {
        return 0;
      }
      const locale = await partnerLocale(deps.db, row.partner);
      // The welcome email states the terms in force for this partner — their group and own
      // override included — never the group itself; the invite email above keeps the
      // program's, because its reader has not joined anything yet.
      const effective = (await effectiveTerms(deps.db, [row.partner.id])).get(row.partner.id);
      // Before sending: a retry after a failed send only keeps the first date.
      await noteWelcome(deps.db, row.partner.id);
      await mailer.send(
        partnerApprovedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          productName: brand.name.trim() || row.programName,
          url: url(`/portal/links?program=${row.partner.programId}`),
          terms: effective
            ? termsText(
                { ...rateColumns(effective.rate), ...durationColumns(effective.duration) },
                locale,
              )
            : termsText(row.program, locale),
          locale,
          ...(await startingKit(
            deps.db,
            row.partner.id,
            row.program,
            deps.trackingDomain,
            deps.sellsInApp,
          )),
        }),
      );
      return 1;
    }
    case "partner_start":
    case "partner_check_in": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || !deps.authSecret) return 0;
      const person = {
        to: row.partner.email,
        name: row.partner.name,
        programName: row.programName,
        productName: brand.name.trim() || row.programName,
        stopUrl: stopEmailsUrl(deps.appUrl, deps.authSecret, row.partner.id),
        locale: await partnerLocale(deps.db, row.partner),
      };
      const kit = await startingKit(
        deps.db,
        row.partner.id,
        row.program,
        deps.trackingDomain,
        deps.sellsInApp,
      );
      const email =
        notification.type === "partner_start"
          ? partnerStartEmail({
              ...person,
              ...kit,
              ...(await startFacts(deps.db, row.partner, kit, brand, person.locale)),
              url: url(`/portal/links?program=${row.partner.programId}`),
            })
          : partnerCheckInEmail({ ...person, link: kit.shortLink ?? kit.referralLink });
      return sendStartEmail(deps.db, notification.type, row.partner.id, () => mailer.send(email));
    }
    case "partner_rejected": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "rejected") return 0;
      await mailer.send(
        partnerRejectedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          reason: row.partner.statusReason,
          locale: await partnerLocale(deps.db, row.partner),
        }),
      );
      return 1;
    }
    case "partner_invited": {
      const [program] = await deps.db
        .select()
        .from(programs)
        .where(eq(programs.id, notification.programId));
      if (!program || !isProgramOpen(program, new Date())) return 0;
      const [config] = await deps.db.select().from(settings);
      const locale = notification.locale ?? (await instanceLocale(deps.db));
      const discountLive = await programDiscountLive(deps.db, program);
      await mailer.send(
        partnerInvitedEmail({
          to: notification.email,
          name: notification.name,
          businessName: config?.businessName ?? "",
          programName: program.name,
          url: url(`/join/${program.slug}`),
          terms: termsText(program, locale),
          discount:
            discountLive && program.discountBps && program.couponDuration
              ? describeDiscount(
                  {
                    percentOff: program.discountBps / 100,
                    duration: program.couponDuration,
                    months: program.couponDurationMonths,
                  },
                  locale,
                )
              : null,
          locale,
        }),
      );
      return 1;
    }
    case "commission_earned": {
      const [entry] = await deps.db
        .select()
        .from(commissionEntries)
        .where(eq(commissionEntries.id, notification.entryId));
      if (!entry || entry.kind !== "earning" || !entry.referralId) return 0;
      // An imported customer paid on the old platform before this instance existed: this
      // earning is not their first payment, whatever the ledger here says.
      const [referralRow] = await deps.db
        .select({ earnedSince: referrals.earnedSince })
        .from(referrals)
        .where(eq(referrals.id, entry.referralId));
      if (referralRow?.earnedSince) return 0;
      // Only the first payment of a customer: renewals would flood the inbox.
      const [first] = await deps.db
        .select({ id: commissionEntries.id })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.referralId, entry.referralId),
            eq(commissionEntries.kind, "earning"),
          ),
        )
        .orderBy(asc(commissionEntries.createdAt), asc(commissionEntries.id))
        .limit(1);
      if (first?.id !== entry.id) return 0;
      const row = await membership(deps.db, entry.partnerId);
      if (!row) return 0;
      const [[config], payee, [unpaid]] = await Promise.all([
        deps.db
          .select({ payoutDay: settings.payoutDay, minimums: settings.payoutMinimums })
          .from(settings),
        row.partner.userId
          ? deps.db
              .select({ userId: payeeDetails.userId })
              .from(payeeDetails)
              .where(eq(payeeDetails.userId, row.partner.userId))
          : Promise.resolve([]),
        // What the partner will have to be paid in this currency, this commission included.
        deps.db
          .select({
            amount: sql<number>`coalesce(sum(${commissionEntries.amount}), 0)::bigint`.mapWith(
              Number,
            ),
          })
          .from(commissionEntries)
          .leftJoin(payoutItems, eq(payoutItems.entryId, commissionEntries.id))
          .where(
            and(
              eq(commissionEntries.partnerId, entry.partnerId),
              eq(commissionEntries.currency, entry.currency),
              inArray(commissionEntries.state, ["pending", "approved"]),
              sql`${payoutItems.entryId} is null`,
            ),
          ),
      ]);
      const clears = entry.state === "pending" ? entry.availableAt : new Date();
      const locale = await partnerLocale(deps.db, row.partner);
      const minimum = config?.minimums?.[entry.currency] ?? 0;
      const belowMinimum =
        minimum > 0 && (unpaid?.amount ?? 0) < minimum
          ? money(minimum, entry.currency, locale)
          : null;
      await mailer.send(
        commissionEarnedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          amount: money(entry.amount, entry.currency, locale),
          belowMinimum,
          locale,
          payable:
            entry.state !== "pending"
              ? "now"
              : entry.availableAt > new Date()
                ? { on: entry.availableAt }
                : "soon",
          paidOn: config?.payoutDay ? expectedPayoutDate(config.payoutDay, clears) : null,
          needsPayoutMethod: payee.length === 0,
          test: entry.test,
          url: url(`/portal/payouts?program=${row.partner.programId}`),
          payoutMethodUrl: url(`/portal/account?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "commission_reversed": {
      const [entry] = await deps.db
        .select()
        .from(commissionEntries)
        .where(eq(commissionEntries.id, notification.entryId));
      if (!entry || entry.kind !== "reversal" || entry.state === "void") return 0;
      const row = await membership(deps.db, entry.partnerId);
      if (!row) return 0;
      const locale = await partnerLocale(deps.db, row.partner);
      await mailer.send(
        commissionReversedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          amount: money(Math.abs(entry.amount), entry.currency, locale),
          reason: notification.reason,
          url: url(`/portal/payouts?program=${row.partner.programId}`),
          locale,
        }),
      );
      return 1;
    }
    case "commissions_approved": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row) return 0;
      const balances = await deps.db
        .select({
          currency: commissionEntries.currency,
          amount: sql<number>`sum(${commissionEntries.amount})::bigint`.mapWith(Number),
        })
        .from(commissionEntries)
        .leftJoin(payoutItems, eq(payoutItems.entryId, commissionEntries.id))
        .where(
          and(
            eq(commissionEntries.partnerId, notification.partnerId),
            eq(commissionEntries.state, "approved"),
            sql`${payoutItems.entryId} is null`,
          ),
        )
        .groupBy(commissionEntries.currency);
      if (balances.length === 0) return 0;
      const locale = await partnerLocale(deps.db, row.partner);
      await mailer.send(
        commissionsApprovedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          count: notification.count,
          balance: balances.map((b) => money(b.amount, b.currency, locale)).join(" + "),
          url: url(`/portal/payouts?program=${row.partner.programId}`),
          locale,
        }),
      );
      return 1;
    }
    case "payout_failed": {
      const [row] = await deps.db
        .select({ payout: payouts, partner: partners, programName: programs.name })
        .from(payouts)
        .innerJoin(partners, eq(partners.id, payouts.partnerId))
        .innerJoin(programs, eq(programs.id, partners.programId))
        .where(eq(payouts.id, notification.payoutId));
      if (!row || row.payout.status !== "failed") return 0;
      const locale = await partnerLocale(deps.db, row.partner);
      await mailer.send(
        payoutFailedEmail({
          to: row.partner.email,
          name: row.partner.name,
          locale,
          amount: money(row.payout.amount, row.payout.currency, locale),
          programName: row.programName,
          error: row.payout.error,
          url: url(`/portal/payouts?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "payout_method_needed": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row) return 0;
      const locale = await partnerLocale(deps.db, row.partner);
      await mailer.send(
        payoutMethodNeededEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          locale,
          amount: money(notification.amount, notification.currency, locale),
          url: url(`/portal/payouts?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "payout_batch_ready": {
      const rows = await deps.db
        .select({ amount: payouts.amount, currency: payouts.currency })
        .from(payouts)
        .where(eq(payouts.batchId, notification.batchId));
      if (rows.length === 0) return 0;
      const totalsByCurrency = new Map<string, number>();
      for (const row of rows) {
        totalsByCurrency.set(row.currency, (totalsByCurrency.get(row.currency) ?? 0) + row.amount);
      }
      return sendToEach(await staff(), ({ email: to, locale }) =>
        mailer.send(
          payoutBatchReadyEmail({
            to,
            payouts: rows.length,
            totals: [...totalsByCurrency.entries()].map(([currency, amount]) =>
              money(amount, currency, locale),
            ),
            url: url("/admin/payouts"),
            locale,
          }),
        ),
      );
    }
    case "program_ended": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "approved" || isProgramOpen(row.program, new Date())) {
        return 0;
      }
      await mailer.send(
        programEndedEmail({
          to: row.partner.email,
          name: row.partner.name,
          locale: await partnerLocale(deps.db, row.partner),
          programName: row.programName,
          url: url(`/portal?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "payout_paid": {
      const [row] = await deps.db
        .select({ payout: payouts, partner: partners, programName: programs.name })
        .from(payouts)
        .innerJoin(partners, eq(partners.id, payouts.partnerId))
        .innerJoin(programs, eq(programs.id, partners.programId))
        .where(eq(payouts.id, notification.payoutId));
      if (!row || row.payout.status !== "paid") return 0;
      const locale = await partnerLocale(deps.db, row.partner);
      await mailer.send(
        payoutPaidEmail({
          to: row.partner.email,
          name: row.partner.name,
          locale,
          amount: money(row.payout.amount, row.payout.currency, locale),
          programName: row.programName,
          reference: row.payout.reference,
          url: url(`/portal/payouts?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "payee_changed": {
      const [user] = await deps.db
        .select({ email: users.email, name: users.name, locale: users.locale })
        .from(users)
        .where(eq(users.id, notification.userId));
      if (!user) return 0;
      await mailer.send(
        payeeChangedEmail({
          to: user.email,
          name: user.name,
          businessName: brand.name,
          url: url("/portal/account"),
          locale: asLocale(user.locale) ?? (await instanceLocale(deps.db)),
        }),
      );
      return 1;
    }
    default:
      return 0;
  }
}
