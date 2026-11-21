import {
  type CommissionDuration,
  type CommissionRate,
  createId,
  type PartnerStatus,
  validateCommissionRule,
} from "@betterrewards/core";
import { and, eq, sql } from "drizzle-orm";
import { pgErrorCode, UNIQUE_VIOLATION } from "../db/errors";
import type { Database, Executor } from "../db/index";
import {
  partnerOverrides,
  partners,
  programs,
  promotionCodes,
  referralCodes,
  settings,
  users,
} from "../db/schema/index";
import type { StripeAccount } from "../stripe/account";
import { normalizeCode } from "../tracking/clicks";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { slugify } from "./programs";
import { durationColumns, rateColumns } from "./terms";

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
  const code = await generateReferralCode(db, partner.name);
  await db.insert(referralCodes).values({ id: createId("rfc"), partnerId: partner.id, code });
  return code;
}

/**
 * On approval with a discount program: one Stripe Promotion Code per partner on the program's
 * coupon (decision Q3: the owner's key may write Coupons/Promotion codes). Failures surface to
 * the caller; the partner stays approved and the code can be retried from the admin UI.
 */
export async function ensurePromotionCode(
  db: Database,
  account: StripeAccount | null,
  partnerId: string,
): Promise<{ code: string } | null> {
  const [row] = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(partners.id, partnerId));
  if (!row || row.partner.status !== "approved" || !row.program.stripeCouponId) return null;

  const [existing] = await db
    .select()
    .from(promotionCodes)
    .where(
      and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.programId, row.program.id)),
    );
  if (existing) {
    if (!existing.active && account) {
      await account.setPromotionCodeActive(existing.stripePromotionCodeId, true);
      await db
        .update(promotionCodes)
        .set({ active: true })
        .where(eq(promotionCodes.id, existing.id));
    }
    return { code: existing.code };
  }
  if (!account) return null;

  const referralCode = await ensureReferralCode(db, row.partner);
  const promo = await account.createPromotionCode({
    couponId: row.program.stripeCouponId,
    code: referralCode.toUpperCase(),
    metadata: { betterrewards_partner_id: partnerId },
  });
  await db.insert(promotionCodes).values({
    id: createId("prc"),
    partnerId,
    programId: row.program.id,
    code: promo.code,
    stripePromotionCodeId: promo.id,
    stripeCouponId: row.program.stripeCouponId,
    origin: "created",
  });
  return { code: promo.code };
}

/** Partner sign-up from the public join page (the user is already signed in). */
export async function applyToProgram(
  db: Database,
  account: StripeAccount | null,
  input: { userId: string; email: string; programSlug: string; name: string; note: string | null },
): Promise<PartnerRow> {
  const [program] = await db
    .select()
    .from(programs)
    .where(and(eq(programs.slug, input.programSlug), eq(programs.status, "active")));
  if (!program) throw notFound("Program");

  // One membership per program; the same account may join several programs.
  const [existing] = await db
    .select()
    .from(partners)
    .where(
      and(
        eq(partners.programId, program.id),
        sql`(${partners.userId} = ${input.userId} or lower(${partners.email}) = ${input.email.toLowerCase()})`,
      ),
    );
  if (existing) {
    if (!existing.userId) {
      await db.update(partners).set({ userId: input.userId }).where(eq(partners.id, existing.id));
    }
    return existing;
  }

  const [config] = await db.select().from(settings);
  const status: PartnerStatus = config?.autoApprovePartners ? "approved" : "pending";
  const partner = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(partners)
      .values({
        id: createId("ptr"),
        userId: input.userId,
        programId: program.id,
        status,
        name: input.name,
        email: input.email.toLowerCase(),
        applicationNote: input.note,
        statusChangedAt: new Date(),
      })
      .returning();
    if (!created) throw new Error("Partner insert returned nothing");
    if (status === "approved") await ensureReferralCode(tx, created);
    await recordAudit(tx, {
      type: "partner.applied",
      actorUserId: input.userId,
      subjectType: "partner",
      subjectId: created.id,
      data: { status },
    });
    return created;
  });
  if (status === "approved") await ensurePromotionCode(db, account, partner.id);
  return partner;
}

/** A partner added by the owner. They can sign in later with the same email. */
export async function createPartner(
  db: Database,
  account: StripeAccount | null,
  input: {
    name: string;
    email: string;
    programId: string;
    externalId: string | null;
    approve: boolean;
  },
  actorUserId: string | null,
): Promise<string> {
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
  if (input.approve) await ensurePromotionCode(db, account, id);
  return id;
}

/**
 * Approve, reject or suspend. Suspension and rejection stop new attribution immediately and
 * deactivate the partner's Stripe promotion codes; already-attributed customers keep earning
 * for suspended partners only.
 */
export async function setPartnerStatus(
  db: Database,
  account: StripeAccount | null,
  partnerId: string,
  status: Exclude<PartnerStatus, "pending">,
  actorUserId: string,
): Promise<void> {
  const [partner] = await db.select().from(partners).where(eq(partners.id, partnerId));
  if (!partner) throw notFound("Partner");
  await db.transaction(async (tx) => {
    await tx
      .update(partners)
      .set({ status, statusChangedAt: new Date() })
      .where(eq(partners.id, partnerId));
    if (status === "approved") await ensureReferralCode(tx, { ...partner, status });
    await recordAudit(tx, {
      type: `partner.${status}`,
      actorUserId,
      subjectType: "partner",
      subjectId: partnerId,
      data: { from: partner.status },
    });
  });

  if (status === "approved") {
    await ensurePromotionCode(db, account, partnerId);
    return;
  }
  const codes = await db
    .select()
    .from(promotionCodes)
    .where(and(eq(promotionCodes.partnerId, partnerId), eq(promotionCodes.active, true)));
  for (const code of codes) {
    if (account) await account.setPromotionCodeActive(code.stripePromotionCodeId, false);
    await db.update(promotionCodes).set({ active: false }).where(eq(promotionCodes.id, code.id));
  }
}

export type OverrideInput = {
  rate: CommissionRate | null;
  duration: CommissionDuration | null;
  holdDays: number | null;
};

export async function setPartnerOverride(
  db: Database,
  partnerId: string,
  input: OverrideInput,
  actorUserId: string,
): Promise<void> {
  const issues = validateCommissionRule({
    rate: input.rate ?? { type: "percent", bps: 0 },
    duration: input.duration ?? { kind: "lifetime" },
    holdDays: input.holdDays ?? 0,
  });
  if (issues.length > 0) {
    throw new ServiceError("invalid_terms", issues.map((i) => `${i.path} ${i.message}`).join("; "));
  }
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

/** Map a promotion code the owner created in Stripe to a partner (Promotion codes: read). */
export async function mapPromotionCode(
  db: Database,
  account: StripeAccount | null,
  partnerId: string,
  stripePromotionCodeId: string,
  actorUserId: string,
): Promise<void> {
  if (!account) throw new ServiceError("stripe_not_configured", "STRIPE_API_KEY is not set");
  const [partner] = await db.select().from(partners).where(eq(partners.id, partnerId));
  if (!partner) throw notFound("Partner");
  const promo = await account.retrievePromotionCode(stripePromotionCodeId);
  if (!promo)
    throw new ServiceError("unknown_promotion_code", "Promotion code not found in Stripe");
  await db
    .insert(promotionCodes)
    .values({
      id: createId("prc"),
      partnerId,
      programId: partner.programId,
      code: promo.code,
      stripePromotionCodeId: promo.id,
      stripeCouponId: promo.couponId,
      origin: "mapped",
    })
    .onConflictDoNothing();
  await recordAudit(db, {
    type: "partner.promotion_code_mapped",
    actorUserId,
    subjectType: "partner",
    subjectId: partnerId,
    data: { stripePromotionCodeId },
  });
}
