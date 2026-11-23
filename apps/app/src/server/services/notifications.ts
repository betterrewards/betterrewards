import { formatMinorUnits, isProgramOpen } from "@betterrewards/core";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { partners, payouts, programs, users } from "../db/schema/index";
import type { Mailer } from "../email/mailer";
import {
  networkApplicationsEmail,
  partnerAppliedEmail,
  partnerApprovedEmail,
  partnerRejectedEmail,
  payoutPaidEmail,
  programEndedEmail,
} from "../email/templates";

// Notification emails, queued by request handlers and sent by the worker (QUEUES.notification),
// so a slow or failing mail server never blocks a request and sends are retried.

export const notificationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("partner_applied"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_approved"), partnerId: z.string() }),
  z.object({ type: z.literal("partner_rejected"), partnerId: z.string() }),
  z.object({ type: z.literal("program_ended"), partnerId: z.string() }),
  z.object({ type: z.literal("network_applications"), count: z.number().int().positive() }),
  z.object({ type: z.literal("payout_paid"), payoutId: z.string() }),
]);

export type Notification = z.infer<typeof notificationSchema>;

export type NotifyDeps = { db: Database; mailer: Mailer; appUrl: string };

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
      program: { status: programs.status, endsAt: programs.endsAt },
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  return row ?? null;
}

/** Returns how many emails were sent. */
export async function sendNotification(deps: NotifyDeps, raw: unknown): Promise<number> {
  const notification = notificationSchema.parse(raw);
  const url = (path: string) => new URL(path, deps.appUrl).toString();
  switch (notification.type) {
    case "partner_applied": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "pending") return 0;
      const recipients = await staffEmails(deps.db);
      for (const to of recipients) {
        await deps.mailer.send(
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
        await deps.mailer.send(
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
      await deps.mailer.send(
        partnerApprovedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
          url: url(`/portal?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    case "partner_rejected": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "rejected") return 0;
      await deps.mailer.send(
        partnerRejectedEmail({
          to: row.partner.email,
          name: row.partner.name,
          programName: row.programName,
        }),
      );
      return 1;
    }
    case "program_ended": {
      const row = await membership(deps.db, notification.partnerId);
      if (!row || row.partner.status !== "approved" || isProgramOpen(row.program, new Date())) {
        return 0;
      }
      await deps.mailer.send(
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
      await deps.mailer.send(
        payoutPaidEmail({
          to: row.partner.email,
          name: row.partner.name,
          amount: `${formatMinorUnits(row.payout.amount, row.payout.currency)} ${row.payout.currency.toUpperCase()}`,
          programName: row.programName,
          reference: row.payout.reference,
          url: url(`/portal?program=${row.partner.programId}`),
        }),
      );
      return 1;
    }
    default:
      return 0;
  }
}
