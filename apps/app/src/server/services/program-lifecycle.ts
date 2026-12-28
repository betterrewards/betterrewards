import { isProgramOpen } from "@betterrewards/core";
import { and, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { partners, programs, promotionCodes } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { ensurePromotionCode, reopenPartnerCodes, syncPromotionCode } from "./partners";

// Closing a program stops new attribution (checked wherever a link or code is used) and turns
// off its Stripe promotion codes. Customers it already attributed keep earning.

const CLOSED_PARTNER_STATUSES = ["suspended", "rejected"] as const;

/** Turns off a closed program's active Stripe codes. Failures stay active for the next sweep. */
async function deactivateCodes(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  programId: string,
) {
  if (!promotions) return 0;
  const codes = await db
    .select({
      id: promotionCodes.id,
      externalId: promotionCodes.externalId,
      code: promotionCodes.code,
      couponId: promotionCodes.couponId,
      partnerId: promotionCodes.partnerId,
    })
    .from(promotionCodes)
    .where(and(eq(promotionCodes.programId, programId), eq(promotionCodes.active, true)));
  let deactivated = 0;
  for (const code of codes) {
    if (await syncPromotionCode(db, promotions, code, false)) deactivated++;
  }
  return deactivated;
}

/**
 * Whether people without the join link may find the program: open, and listed. Every place that
 * shows programs to someone who did not bring a link (the `/` directory, the sitemap, the
 * portal's other programs, onboarding) asks this; partner directories read `listed` from the
 * Admin API and should too. An unlisted program is invite-only: its join page works for whoever
 * has the link, and search engines are asked not to index it.
 */
export function isProgramDiscoverable(
  program: { status: "active" | "archived"; endsAt: Date | null; listed: boolean },
  now: Date,
): boolean {
  return program.listed && isProgramOpen({ status: program.status, endsAt: program.endsAt }, now);
}

export async function approvedPartnerIds(db: Database, programId: string): Promise<string[]> {
  const rows = await db
    .select({ id: partners.id })
    .from(partners)
    .where(and(eq(partners.programId, programId), eq(partners.status, "approved")));
  return rows.map((row) => row.id);
}

export async function setProgramArchived(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  programId: string,
  archived: boolean,
  actorUserId: string | null,
  now = new Date(),
): Promise<{ changed: boolean }> {
  const [program] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!program) throw notFound("Program");
  if ((program.status === "archived") === archived) return { changed: false };
  if (!archived && !isProgramOpen({ status: "active", endsAt: program.endsAt }, now)) {
    throw new ServiceError("program_ended", "Extend or clear the end date before restoring");
  }
  // An archived program is never the default; a restored one takes the role if nobody has it.
  const hasDefault = (await db.$count(programs, eq(programs.isDefault, true))) > 0;
  await db
    .update(programs)
    .set(
      archived
        ? { status: "archived", isDefault: false }
        : { status: "active", isDefault: !hasDefault },
    )
    .where(eq(programs.id, programId));
  await recordAudit(db, {
    type: archived ? "program.archived" : "program.restored",
    actorUserId,
    subjectType: "program",
    subjectId: programId,
  });
  if (archived) {
    await deactivateCodes(db, promotions, programId);
    return { changed: true };
  }
  for (const partnerId of await approvedPartnerIds(db, programId)) {
    await reopenPartnerCodes(db, promotions, partnerId, now);
    try {
      await ensurePromotionCode(db, promotions, partnerId, now);
    } catch (error) {
      console.error(`[programs] could not create a promotion code for ${partnerId}`, error);
    }
  }
  return { changed: true };
}

/** Queues one "program ended" email per approved partner. */
export async function queueProgramEndedEmails(db: Database, jobs: JobSender, programId: string) {
  const approved = await approvedPartnerIds(db, programId);
  for (const partnerId of approved) {
    await jobs.send(
      QUEUES.notification,
      { type: "program_ended", partnerId },
      { singletonKey: `program-ended:${partnerId}` },
    );
  }
  return approved.length;
}

/**
 * Scheduled: archives programs past their end date, and retries any Stripe code whose state
 * disagrees with its program or partner. A default program that ended stops being the default.
 */
export async function sweepPrograms(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  now: Date,
) {
  const ended = await db
    .update(programs)
    .set({ status: "archived", isDefault: false })
    .where(
      and(eq(programs.status, "active"), isNotNull(programs.endsAt), lte(programs.endsAt, now)),
    )
    .returning({ id: programs.id });
  for (const program of ended) {
    await recordAudit(db, {
      type: "program.ended",
      subjectType: "program",
      subjectId: program.id,
    });
  }

  let deactivated = 0;
  let reactivated = 0;
  if (promotions) {
    const code = {
      id: promotionCodes.id,
      externalId: promotionCodes.externalId,
      code: promotionCodes.code,
      couponId: promotionCodes.couponId,
      partnerId: promotionCodes.partnerId,
    };
    const shouldBeOff = await db
      .select(code)
      .from(promotionCodes)
      .innerJoin(programs, eq(programs.id, promotionCodes.programId))
      .innerJoin(partners, eq(partners.id, promotionCodes.partnerId))
      .where(
        and(
          eq(promotionCodes.active, true),
          or(
            eq(programs.status, "archived"),
            inArray(partners.status, [...CLOSED_PARTNER_STATUSES]),
          ),
        ),
      );
    for (const row of shouldBeOff) {
      if (await syncPromotionCode(db, promotions, row, false)) deactivated++;
    }
    const shouldBeOn = await db
      .select(code)
      .from(promotionCodes)
      .innerJoin(programs, eq(programs.id, promotionCodes.programId))
      .innerJoin(partners, eq(partners.id, promotionCodes.partnerId))
      .where(
        and(
          eq(promotionCodes.active, false),
          eq(programs.status, "active"),
          or(isNull(programs.endsAt), gt(programs.endsAt, now)),
          eq(partners.status, "approved"),
        ),
      );
    for (const row of shouldBeOn) {
      if (await syncPromotionCode(db, promotions, row, true)) reactivated++;
    }
  }
  return {
    ended: ended.length,
    endedProgramIds: ended.map((program) => program.id),
    deactivated,
    reactivated,
  };
}

/** Per program: Stripe codes that should be off but are on, and the reverse. */
export async function programCodeIssues(db: Database, now: Date) {
  const rows = await db
    .select({
      programId: promotionCodes.programId,
      stuckOn: sql<number>`(count(*) filter (where ${promotionCodes.active} and (${programs.status} = 'archived' or ${partners.status} in ('suspended', 'rejected'))))::int`,
      stuckOff: sql<number>`(count(*) filter (where not ${promotionCodes.active} and ${programs.status} = 'active' and (${programs.endsAt} is null or ${programs.endsAt} > ${now.toISOString()}::timestamptz) and ${partners.status} = 'approved'))::int`,
    })
    .from(promotionCodes)
    .innerJoin(programs, eq(programs.id, promotionCodes.programId))
    .innerJoin(partners, eq(partners.id, promotionCodes.partnerId))
    .groupBy(promotionCodes.programId);
  return new Map(rows.map((row) => [row.programId, row]));
}
