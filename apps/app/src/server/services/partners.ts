import {
  type CommissionDuration,
  type CommissionRate,
  createId,
  isProgramOpen,
  type PartnerStatus,
  validateCommissionRule,
} from "@betterrewards/core";
import { and, eq, or, sql } from "drizzle-orm";
import { pgErrorCode, UNIQUE_VIOLATION } from "../db/errors";
import type { Database, Executor, Transaction } from "../db/index";
import {
  partnerOverrides,
  partners,
  programs,
  promotionCodes,
  referralCodes,
  settings,
  users,
  type PartnerSourceAttribute,
} from "../db/schema/index";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import { slugify } from "../../lib/links";
import { normalizeCode } from "../tracking/clicks";
import { recordAudit } from "./audit";
import { emitChange, partnerChanged } from "./change-events";
import { partnerAgreement } from "./branding";
import { isCodeAvailable } from "./codes";
import { notFound, ServiceError } from "./errors";
import { durationColumns, rateColumns } from "./terms";
import { enqueueWebhookEvent } from "./webhooks";

type PartnerRow = typeof partners.$inferSelect;

function randomSuffix(): string {
  return createId("x").slice(-6);
}

/** A unique, readable referral code derived from the partner's name. */
async function generateReferralCode(db: Executor, name: string): Promise<string> {
  const base = slugify(name).replaceAll("-", "").slice(0, 16) || "partner";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = attempt === 0 ? base : `${base}${randomSuffix()}`;
    const [taken] = await db
      .select({ id: referralCodes.id })
      .from(referralCodes)
      .where(eq(referralCodes.code, candidate));
    if (!taken && candidate.length >= 2) return candidate;
  }
  return `p${randomSuffix()}${randomSuffix()}`;
}

async function ensureReferralCode(db: Executor, partner: PartnerRow): Promise<string> {
  const [existing] = await db
    .select({ code: referralCodes.code })
    .from(referralCodes)
    .where(eq(referralCodes.partnerId, partner.id))
    .limit(1);
  if (existing) return existing.code;
  // The code the partner asked for, unless something took it since they applied.
  const requested = partner.requestedCode?.toLowerCase();
  const [requestedTaken] = requested
    ? await db
        .select({ id: referralCodes.id })
        .from(referralCodes)
        .where(eq(referralCodes.code, requested))
    : [];
  const code =
    requested && !requestedTaken ? requested : await generateReferralCode(db, partner.name);
  await db.insert(referralCodes).values({ id: createId("rfc"), partnerId: partner.id, code });
  return code;
}

const programClosed = () =>
  new ServiceError("program_closed", "This program has ended. Restore it first.");

/**
 * Sets a promotion code on or off in Stripe, then records it. A key without write access can
 * still read the code, so a change the owner made by hand in Stripe is picked up. Returns false
 * while Stripe and the requested state disagree; the program sweep tries again.
 */
export async function syncPromotionCode(
  db: Database,
  promotions: PromotionCodeIssuer,
  code: { id: string; externalId: string; code?: string; couponId?: string; partnerId?: string },
  active: boolean,
): Promise<boolean> {
  try {
    const replaced = await promotions.setPromotionCodeActive(
      code.externalId,
      active,
      code.code && code.couponId && code.partnerId
        ? {
            code: code.code,
            couponId: code.couponId,
            metadata: { betterrewards_partner_id: code.partnerId },
          }
        : undefined,
    );
    // The provider made the code again under a new id (it could not turn the old one back on).
    if (replaced && replaced.id !== code.externalId) {
      await db
        .update(promotionCodes)
        .set({ active, externalId: replaced.id })
        .where(eq(promotionCodes.id, code.id));
      return true;
    }
  } catch (error) {
    const inStripe = await promotions.promotionCodeActive(code.externalId).catch(() => undefined);
    // A code deleted in Stripe counts as off.
    if (inStripe === undefined || (inStripe ?? false) !== active) {
      console.error(
        `[codes] could not turn promotion code ${code.id} ${active ? "on" : "off"}`,
        error,
      );
      return false;
    }
  }
  await db.update(promotionCodes).set({ active }).where(eq(promotionCodes.id, code.id));
  return true;
}

/** Turns all of an approved partner's codes back on, including ones mapped from Stripe. */
export async function reopenPartnerCodes(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  partnerId: string,
  now = new Date(),
): Promise<void> {
  if (!promotions) return;
  const [row] = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  if (row?.partner.status !== "approved" || !isProgramOpen(row.program, now)) return;
  const closed = await db
    .select()
    .from(promotionCodes)
    .where(and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.active, false)));
  for (const code of closed) await syncPromotionCode(db, promotions, code, true);
}

/**
 * On approval with a discount program: one Stripe Promotion Code per partner on the program's
 * coupon (decision Q3: the owner's key may write Coupons/Promotion codes). Failures surface to
 * the caller; the partner stays approved and the code can be retried from the admin UI.
 */
export async function ensurePromotionCode(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  partnerId: string,
  now = new Date(),
): Promise<{ code: string } | null> {
  const [row] = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  if (!row || row.partner.status !== "approved" || !row.program.couponId) return null;
  // A closed program's codes stay off; restoring the program turns them back on.
  if (!isProgramOpen({ status: row.program.status, endsAt: row.program.endsAt }, now)) return null;

  const [existing] = await db
    .select()
    .from(promotionCodes)
    .where(
      and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.programId, row.program.id)),
    );
  if (existing) {
    if (!existing.active && promotions) await syncPromotionCode(db, promotions, existing, true);
    return { code: existing.code };
  }
  if (!promotions) return null;

  const referralCode = await ensureReferralCode(db, row.partner);
  const promo = await promotions.createPromotionCode({
    couponId: row.program.couponId,
    code: referralCode.toUpperCase(),
    metadata: { betterrewards_partner_id: partnerId },
  });
  await db.insert(promotionCodes).values({
    id: createId("prc"),
    partnerId,
    programId: row.program.id,
    code: promo.code,
    externalId: promo.id,
    couponId: row.program.couponId,
    origin: "created",
  });
  return { code: promo.code };
}

/** Where an application came from when it did not come from the join page. */
export type ApplicationSource = {
  source: string;
  sourceRef: string;
  attributes: PartnerSourceAttribute[];
};

/** A pending application announces itself; an auto-approved one does not (it was not reviewed). */
async function announceApplication(db: Executor, partner: PartnerRow, now: Date): Promise<void> {
  if (partner.status !== "pending") return;
  await enqueueWebhookEvent(db, {
    type: "partner.applied",
    data: { partner_id: partner.id, program_id: partner.programId },
    now,
  });
}

/**
 * Partner sign-up: from the public join page (the user is signed in), or from an application
 * the Admin API received (`source`; the applicant may not have an account yet).
 */
export async function applyToProgram(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  input: {
    userId: string | null;
    email: string;
    program: { slug: string } | { id: string };
    name: string;
    note: string | null;
    /** The code the partner would like; checked for availability. */
    customCode?: string | null;
    /** Required when the owner has a partner agreement. */
    acceptedTerms?: boolean;
    /** The language of the page they applied on. */
    locale?: "en" | "zh" | null;
    source?: ApplicationSource;
  },
  now = new Date(),
): Promise<PartnerRow> {
  const [program] = await db
    .select()
    .from(programs)
    .where(
      "slug" in input.program
        ? eq(programs.slug, input.program.slug)
        : eq(programs.id, input.program.id),
    );
  if (!program || !isProgramOpen({ status: program.status, endsAt: program.endsAt }, now)) {
    throw notFound("Program");
  }
  const email = input.email.toLowerCase();
  const sourceColumns = input.source
    ? {
        source: input.source.source,
        sourceRef: input.source.sourceRef,
        sourceAttributes: input.source.attributes,
      }
    : {};

  // One membership per program; the same account may join several programs.
  const [existing] = await db
    .select()
    .from(partners)
    .where(
      and(
        eq(partners.programId, program.id),
        input.userId
          ? sql`(${partners.userId} = ${input.userId} or lower(${partners.email}) = ${email})`
          : sql`lower(${partners.email}) = ${email}`,
      ),
    );
  if (existing && !existing.leftAt && existing.status !== "rejected") {
    if (!existing.userId && input.userId) {
      await db.update(partners).set({ userId: input.userId }).where(eq(partners.id, existing.id));
    }
    return existing;
  }

  const agreement = await partnerAgreement(db);
  if (agreement && !input.acceptedTerms) {
    throw new ServiceError("terms_required", "Please accept the partner agreement");
  }
  const terms = agreement ? { termsAcceptedAt: now, termsVersion: agreement.version } : {};
  const customCode = input.customCode?.trim() || null;
  if (customCode && !(await isCodeAvailable(db, promotions, customCode))) {
    throw new ServiceError("code_taken", "That code is already taken");
  }

  const [config] = await db.select().from(settings);
  const status: PartnerStatus = config?.autoApprovePartners ? "approved" : "pending";
  // Someone who left or was previously rejected applies again on the same membership.
  if (existing) {
    const [rejoined] = await db
      .update(partners)
      .set({
        userId: existing.userId ?? input.userId,
        status,
        leftAt: null,
        statusReason: null,
        name: input.name,
        applicationNote: input.note,
        requestedCode: customCode,
        ...(input.locale ? { locale: input.locale } : {}),
        statusChangedAt: now,
        ...terms,
        ...sourceColumns,
      })
      .where(eq(partners.id, existing.id))
      .returning();
    if (!rejoined) throw new Error("Partner update returned nothing");
    await recordAudit(db, {
      type: existing.leftAt ? "partner.rejoined" : "partner.reapplied",
      actorUserId: input.userId,
      subjectType: "partner",
      subjectId: rejoined.id,
      data: { status, ...(input.source ? { source: input.source.source } : {}) },
    });
    await emitChange(db, partnerChanged(rejoined), now);
    await announceApplication(db, rejoined, now);
    if (status === "approved") {
      await ensureReferralCode(db, rejoined);
      await reopenPartnerCodes(db, promotions, rejoined.id, now);
      await ensurePromotionCode(db, promotions, rejoined.id, now);
    }
    return rejoined;
  }
  let partner: PartnerRow;
  try {
    partner = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(partners)
        .values({
          id: createId("ptr"),
          userId: input.userId,
          programId: program.id,
          status,
          name: input.name,
          email,
          applicationNote: input.note,
          requestedCode: customCode,
          locale: input.locale ?? null,
          statusChangedAt: new Date(),
          ...terms,
          ...sourceColumns,
        })
        .returning();
      if (!created) throw new Error("Partner insert returned nothing");
      if (status === "approved") await ensureReferralCode(tx, created);
      await recordAudit(tx, {
        type: "partner.applied",
        actorUserId: input.userId,
        subjectType: "partner",
        subjectId: created.id,
        data: { status, ...(input.source ? { source: input.source.source } : {}) },
      });
      await emitChange(tx, partnerChanged(created), now);
      await announceApplication(tx, created, now);
      return created;
    });
  } catch (error) {
    if (customCode && pgErrorCode(error) === UNIQUE_VIOLATION) {
      throw new ServiceError("code_taken", "That code is already taken");
    }
    throw error;
  }
  if (status === "approved") await ensurePromotionCode(db, promotions, partner.id);
  return partner;
}

/** A partner added by the owner. They can sign in later with the same email. */
export async function createPartner(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  input: {
    name: string;
    email: string;
    programId: string;
    externalId: string | null;
    approve: boolean;
  },
  actorUserId: string | null,
  now = new Date(),
): Promise<string> {
  const [program] = await db
    .select({ status: programs.status, endsAt: programs.endsAt })
    .from(programs)
    .where(eq(programs.id, input.programId));
  if (!program) throw notFound("Program");
  if (!isProgramOpen(program, now)) throw programClosed();
  const id = createId("ptr");
  const status: PartnerStatus = input.approve ? "approved" : "pending";
  // Link to an existing account with this email (a partner joining another program).
  const [existingUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${input.email.toLowerCase()}`);
  try {
    await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(partners)
        .values({
          id,
          userId: existingUser?.id ?? null,
          programId: input.programId,
          status,
          name: input.name,
          email: input.email.toLowerCase(),
          externalId: input.externalId,
          statusChangedAt: new Date(),
        })
        .returning();
      if (created && input.approve) await ensureReferralCode(tx, created);
      await recordAudit(tx, {
        type: "partner.created",
        actorUserId,
        subjectType: "partner",
        subjectId: id,
      });
      await emitChange(tx, partnerChanged({ id, programId: input.programId }), now);
    });
  } catch (error) {
    if (pgErrorCode(error) === UNIQUE_VIOLATION) {
      throw new ServiceError(
        "duplicate",
        "This email or external id is already a partner in this program",
      );
    }
    throw error;
  }
  if (input.approve) await ensurePromotionCode(db, promotions, id, now);
  return id;
}

/**
 * Approve, reject or suspend. Suspension and rejection stop new attribution immediately and
 * deactivate the partner's Stripe promotion codes; already-attributed customers keep earning
 * for suspended partners only.
 */
export async function setPartnerStatus(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  partnerId: string,
  status: Exclude<PartnerStatus, "pending">,
  actorUserId: string,
  options: {
    now?: Date;
    reason?: string | null;
    /** Runs in the same transaction: what must be saved with the new status, or not at all. */
    inTransaction?: (tx: Transaction) => Promise<void>;
  } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  const [row] = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  if (!row) throw notFound("Partner");
  const { partner, program } = row;
  if (status === "approved" && partner.leftAt) {
    throw new ServiceError("partner_left", "This partner left the program; they can apply again");
  }
  // A closed program takes no new members; a suspended partner can still be reinstated.
  if (
    status === "approved" &&
    (partner.status === "pending" || partner.status === "rejected") &&
    !isProgramOpen(program, now)
  ) {
    throw programClosed();
  }
  await db.transaction(async (tx) => {
    await tx
      .update(partners)
      // A rejected applicant gives their reserved code back.
      .set({
        status,
        statusChangedAt: new Date(),
        statusReason: status === "rejected" ? options.reason?.trim() || null : null,
        ...(status === "rejected" ? { requestedCode: null } : {}),
      })
      .where(eq(partners.id, partnerId));
    if (status === "approved") await ensureReferralCode(tx, { ...partner, status });
    await recordAudit(tx, {
      type: `partner.${status}`,
      actorUserId,
      subjectType: "partner",
      subjectId: partnerId,
      data: { from: partner.status },
    });
    await emitChange(tx, partnerChanged(partner), now);
    await options.inTransaction?.(tx);
  });

  if (status === "approved") {
    await reopenPartnerCodes(db, promotions, partnerId, now);
    await ensurePromotionCode(db, promotions, partnerId, now);
    return;
  }
  const codes = await db
    .select()
    .from(promotionCodes)
    .where(and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.active, true)));
  for (const code of codes) {
    if (promotions) await syncPromotionCode(db, promotions, code, false);
    else
      await db.update(promotionCodes).set({ active: false }).where(eq(promotionCodes.id, code.id));
  }
}

export type OverrideInput = {
  rate: CommissionRate | null;
  duration: CommissionDuration | null;
  holdDays: number | null;
};

/** Validates a nullable terms layer (a partner's or a group's): what is set must be in range. */
export function assertValidTermsInput(input: OverrideInput): void {
  const issues = validateCommissionRule({
    rate: input.rate ?? { type: "percent", bps: 0 },
    duration: input.duration ?? { kind: "lifetime" },
    holdDays: input.holdDays ?? 0,
  });
  if (issues.length > 0) {
    throw new ServiceError("invalid_terms", issues.map((i) => `${i.path} ${i.message}`).join("; "));
  }
}

export async function setPartnerOverride(
  db: Database,
  partnerId: string,
  input: OverrideInput,
  actorUserId: string,
): Promise<void> {
  assertValidTermsInput(input);
  const empty = !input.rate && !input.duration && input.holdDays === null;
  await db.transaction(async (tx) => {
    if (empty) {
      await tx.delete(partnerOverrides).where(eq(partnerOverrides.partnerId, partnerId));
    } else {
      const values = {
        partnerId,
        ...(input.rate
          ? rateColumns(input.rate)
          : { rateType: null, rateBps: null, rateAmount: null, rateCurrency: null }),
        ...(input.duration
          ? durationColumns(input.duration)
          : { durationKind: null, durationMonths: null }),
        holdDays: input.holdDays,
      };
      await tx
        .insert(partnerOverrides)
        .values(values)
        .onConflictDoUpdate({ target: partnerOverrides.partnerId, set: values });
    }
    await recordAudit(tx, {
      type: "partner.override_set",
      actorUserId,
      subjectType: "partner",
      subjectId: partnerId,
      data: { cleared: empty },
    });
  });
}

export async function addReferralCode(
  db: Database,
  partnerId: string,
  rawCode: string,
  actorUserId: string,
): Promise<string> {
  const code = normalizeCode(rawCode);
  if (!code) {
    throw new ServiceError("invalid_code", "Use 2-63 letters, digits, '-' or '_'");
  }
  const inserted = await db
    .insert(referralCodes)
    .values({ id: createId("rfc"), partnerId, code })
    .onConflictDoNothing()
    .returning({ id: referralCodes.id });
  if (inserted.length === 0) throw new ServiceError("duplicate", "This code is already taken");
  await recordAudit(db, {
    type: "partner.code_added",
    actorUserId,
    subjectType: "partner",
    subjectId: partnerId,
    data: { code },
  });
  return code;
}

/**
 * Records a code that exists in the payment provider as this partner's. False when it already is
 * another partner's; recording it for the same partner again changes nothing.
 */
export async function recordMappedPromotionCode(
  tx: Transaction,
  input: {
    partnerId: string;
    programId: string;
    promo: { id: string; code: string; couponId: string };
    actorUserId: string;
  },
): Promise<boolean> {
  const { partnerId, programId, promo, actorUserId } = input;
  const inserted = await tx
    .insert(promotionCodes)
    .values({
      id: createId("prc"),
      partnerId,
      programId,
      code: promo.code,
      externalId: promo.id,
      couponId: promo.couponId,
      origin: "mapped",
    })
    .onConflictDoNothing()
    .returning({ id: promotionCodes.id });
  if (inserted.length === 0) {
    const known = await tx
      .select({ partnerId: promotionCodes.partnerId })
      .from(promotionCodes)
      .where(
        or(
          eq(promotionCodes.externalId, promo.id),
          eq(sql`lower(${promotionCodes.code})`, promo.code.toLowerCase()),
        ),
      );
    return known.every((row) => row.partnerId === partnerId);
  }
  await recordAudit(tx, {
    type: "partner.promotion_code_mapped",
    actorUserId,
    subjectType: "partner",
    subjectId: partnerId,
    data: { externalId: promo.id },
  });
  return true;
}

/** Maps a promotion code the owner made in the payment provider to a partner (read access). */
export async function mapPromotionCode(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  partnerId: string,
  externalId: string,
  actorUserId: string,
): Promise<void> {
  if (!promotions) {
    throw new ServiceError(
      "promotion_codes_unavailable",
      "No connected payment provider keeps promotion codes",
    );
  }
  const [partner] = await db.select().from(partners).where(eq(partners.id, partnerId));
  if (!partner) throw notFound("Partner");
  const promo = await promotions.retrievePromotionCode(externalId);
  if (!promo)
    throw new ServiceError(
      "unknown_promotion_code",
      "Promotion code not found in the payment provider",
    );
  const mapped = await db.transaction((tx) =>
    recordMappedPromotionCode(tx, { partnerId, programId: partner.programId, promo, actorUserId }),
  );
  if (!mapped) {
    throw new ServiceError("duplicate", "This promotion code already belongs to another partner");
  }
}
