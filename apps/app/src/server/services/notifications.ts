import { expectedPayoutDate, formatMinorUnits, isProgramOpen } from "@betterrewards/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import {
  commissionEntries,
  partners,
  payeeDetails,
  payoutItems,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  settings,
  users,
} from "../db/schema/index";
import { brandEmail } from "../email/brand";
import type { Mailer } from "../email/mailer";
import {
  commissionEarnedEmail,
  commissionsApprovedEmail,
  networkApplicationsEmail,
  partnerAppliedEmail,
  partnerApprovedEmail,
  partnerInvitedEmail,
  partnerRejectedEmail,
  payoutBatchReadyEmail,
  payoutFailedEmail,
  payoutMethodNeededEmail,
  payoutPaidEmail,
  programEndedEmail,
} from "../email/templates";
import { partnerShortLink } from "../../lib/links";
import { getBranding } from "./branding";

// Notification emails, queued by request handlers and sent by the worker (QUEUES.notification),
// so a slow or failing mail server never blocks a request and sends are retried.

export const notificationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("partner_applied"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_approved"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_rejected"), partnerId: z.string() }),
  z.object({ type: z.literal("program_ended"), partnerId: z.string() }),
  z.object({
    type: z.literal("partner_invited"),
    programId: z.string(),
    email: z.email(),
    name: z.string().nullable(),
  }),
  z.object({ type: z.literal("commission_earned"), entryId: z.string() }),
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
  z.object({ type: z.literal("network_applications"), count: z.number().int().positive() }),
  z.object({ type: z.literal("payout_paid"), payoutId: z.string() }),
]);

export type Notification = z.infer<typeof notificationSchema>;

export type NotifyDeps = {
  db: Database;
  mailer: Mailer;
  appUrl: string;
  trackingDomain?: string | null;
};

async function staffEmails(db: Database): Promise<string[]> {
  const rows = await db
    .select({ email: users.email })
    .from(users)
    .where(inArray(users.role, ["owner", "admin"]));
  return rows.map((row) => row.email);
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
      },
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  return row ?? null;
}

/** "$120.00", "€35.50", as the portal shows money (en-US, the emails' language). */
const money = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(Number(formatMinorUnits(amount, currency)));
  } catch {
    return `${formatMinorUnits(amount, currency)} ${currency.toUpperCase()}`;
  }
};

/** The partner's link, short link (if configured) and discount code, so the welcome email is enough to start. */
async function startingKit(
  db: Database,
  partnerId: string,
  destinationUrl: string,
  trackingDomain?: string | null,
) {
  const [[code], [promo], [config]] = await Promise.all([
    db
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(and(eq(referralCodes.partnerId, partnerId), sql`${referralCodes.disabledAt} is null`))
      .limit(1),
    db
      .select({ code: promotionCodes.code })
      .from(promotionCodes)
      .where(and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.active, true)))
      .limit(1),
    db.select({ shortLinkTemplate: settings.shortLinkTemplate }).from(settings).limit(1),
  ]);
  let referralLink: string | null = null;
  let shortLink: string | null = null;
  if (code) {
    const link = new URL(destinationUrl);
    link.searchParams.set("via", code.code);
    referralLink = link.toString();
    shortLink = partnerShortLink(
      { template: config?.shortLinkTemplate ?? null, trackingDomain },
      code.code,
    );
  }
  return { referralLink, shortLink, promotionCode: promo?.code ?? null };
}

/** Returns how many emails were sent. */
export async function sendNotification(deps: NotifyDeps, raw: unknown): Promise<number> {
  const notification = notificationSchema.parse(raw);
  const url = (path: string) => new URL(path, deps.appUrl).toString();
  // Every email carries the company's name and logo and comes from the company.
  const brand = await getBranding(deps.db);
  const mailer: Mailer = { send: (message) => deps.mailer.send(brandEmail(message, brand)) };
  switch (notification.type) {
    case "partner_applied": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "pending") return 0;
      const recipients = await staffEmails(deps.db);
      for (const to of recipients) {
        await mailer.send(
          partnerAppliedEmail({
            to,
            partnerName: row.partner.name,
            programName: row.programName,
            url: url(`/admin/partners/${row.partner.id}`),
          }),
        );
      }
      return recipients.length;
    }
    case "network_applications": {
      const recipients = await staffEmails(deps.db);
      for (const to of recipients) {
        await mailer.send(
          networkApplicationsEmail({ to, count: notification.count, url: url("/admin/network") }),
        );
      }
      return recipients.length;
    }
    case "partner_approved": {
      const row = await membership(deps.db, notification.partnerId);
      // A reinstated partner of a closed program gets no welcome to a program that ended.
      if (!row || row.partner.status !== "approved" || !isProgramOpen(row.program, new Date())) {
        return 0;
      }
      await mailer.send(
        partnerApprovedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          url: url(`/portal?program=${row.partner.programId}`),
          ...(await startingKit(
            deps.db,
            row.partner.id,
            row.program.destinationUrl,
            deps.trackingDomain,
          )),
        }),
      );
      return 1;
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
      await mailer.send(
        partnerInvitedEmail({
          to: notification.email,
          name: notification.name,
          businessName: config?.businessName ?? "",
          programName: program.name,
          url: url(`/join/${program.slug}`),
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
      const [[config], payee] = await Promise.all([
        deps.db.select({ payoutDay: settings.payoutDay }).from(settings),
        row.partner.userId
          ? deps.db
              .select({ userId: payeeDetails.userId })
              .from(payeeDetails)
              .where(eq(payeeDetails.userId, row.partner.userId))
          : Promise.resolve([]),
      ]);
      const clears = entry.state === "pending" ? entry.availableAt : new Date();
      await mailer.send(
        commissionEarnedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          amount: money(entry.amount, entry.currency),
          payable:
            entry.state !== "pending"
              ? "now"
              : entry.availableAt > new Date()
                ? { on: entry.availableAt }
                : "soon",
          paidOn: config?.payoutDay ? expectedPayoutDate(config.payoutDay, clears) : null,
          needsPayoutMethod: payee.length === 0,
          url: url(`/portal/payouts?program=${row.partner.programId}`),
          payoutMethodUrl: url(`/portal/account?program=${row.partner.programId}`),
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
          amount: sql<number>`sum(${commissionEntries.amount})::int`,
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
      await mailer.send(
        commissionsApprovedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          count: notification.count,
          balance: balances.map((b) => money(b.amount, b.currency)).join(" + "),
          url: url(`/portal/payouts?program=${row.partner.programId}`),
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
      await mailer.send(
        payoutFailedEmail({
          to: row.partner.email,
          name: row.partner.name,
          amount: money(row.payout.amount, row.payout.currency),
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
      await mailer.send(
        payoutMethodNeededEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          amount: money(notification.amount, notification.currency),
          url: url(`/portal/payouts?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "payout_batch_ready": {
      const count = await deps.db.$count(payouts, eq(payouts.batchId, notification.batchId));
      if (count === 0) return 0;
      const recipients = await staffEmails(deps.db);
      for (const to of recipients) {
        await mailer.send(
          payoutBatchReadyEmail({ to, payouts: count, url: url("/admin/payouts") }),
        );
      }
      return recipients.length;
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
      await mailer.send(
        payoutPaidEmail({
          to: row.partner.email,
          name: row.partner.name,
          amount: money(row.payout.amount, row.payout.currency),
          programName: row.programName,
          reference: row.payout.reference,
          url: url(`/portal/payouts?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    default:
      return 0;
  }
}
