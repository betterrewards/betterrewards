import {
  type CommissionDuration,
  type CommissionRate,
  createId,
  validateCommissionRule,
} from "@betterrewards/core";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { programEligibleProducts, programs } from "../db/schema/index";
import type { StripeAccount } from "../stripe/account";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { durationColumns, rateColumns } from "./terms";

const rateSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("percent"), bps: z.number().int().min(0).max(10_000) }),
  z.object({
    type: z.literal("flat"),
    amount: z.number().int().positive(),
    currency: z.string().regex(/^[a-zA-Z]{3}$/),
  }),
]);

const durationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("first_payment") }),
  z.object({ kind: z.literal("fixed_months"), months: z.number().int().min(1).max(120) }),
  z.object({ kind: z.literal("lifetime") }),
]);

const discountSchema = z
  .object({
    bps: z.number().int().min(1).max(10_000),
    duration: z.enum(["once", "forever", "repeating"]),
    months: z.number().int().min(1).max(120).nullable(),
  })
  .refine((d) => (d.duration === "repeating") === (d.months !== null), {
    message: "months is required for a repeating discount (and only then)",
  });

export const programInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** Shown on the join page and in the network directory. */
  description: z.string().trim().max(2000).nullable().optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .optional(),
  destinationUrl: z.url().refine((url) => /^https?:\/\//.test(url), "must be http(s)"),
  rate: rateSchema,
  duration: durationSchema,
  holdDays: z.number().int().min(0).max(365),
  attributionWindowDays: z.number().int().min(1).max(365),
  discount: discountSchema.nullable(),
  eligibleStripeProductIds: z.array(z.string().regex(/^prod_[A-Za-z0-9]+$/)).max(200),
  endsAt: z.coerce.date().nullable().optional(),
  isDefault: z.boolean().optional(),
});

export type ProgramInput = z.infer<typeof programInputSchema>;

export function slugify(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "program"
  );
}

function assertValidRule(rate: CommissionRate, duration: CommissionDuration, holdDays: number) {
  const issues = validateCommissionRule({ rate, duration, holdDays });
  if (issues.length > 0) {
    throw new ServiceError(
      "invalid_terms",
      issues.map((issue) => `${issue.path} ${issue.message}`).join("; "),
    );
  }
}

export async function listPrograms(db: Database) {
  const rows = await db.select().from(programs).orderBy(asc(programs.createdAt));
  const eligible = await db.select().from(programEligibleProducts);
  return rows.map((program) => ({
    ...program,
    eligibleStripeProductIds: eligible
      .filter((row) => row.programId === program.id)
      .map((row) => row.stripeProductId),
  }));
}

export async function getProgramBySlug(db: Database, slug: string) {
  const [program] = await db.select().from(programs).where(eq(programs.slug, slug));
  return program ?? null;
}

/**
 * Creates a program. A customer discount needs a Stripe Coupon, created here with the owner's
 * key (Coupons: Write). Stripe coupons cannot be edited, so discount terms are fixed afterwards.
 */
export async function createProgram(
  db: Database,
  account: StripeAccount | null,
  input: ProgramInput,
  actorUserId: string | null,
) {
  assertValidRule(input.rate, input.duration, input.holdDays);
  if (input.discount && !account) {
    throw new ServiceError(
      "stripe_not_configured",
      "A customer discount needs STRIPE_API_KEY with Coupons: Write",
    );
  }
  const stripeCouponId =
    input.discount && account
      ? await account.createCoupon({
          name: input.name,
          percentOff: input.discount.bps / 100,
          duration: input.discount.duration,
          durationInMonths: input.discount.months,
        })
      : null;

  const id = createId("prg");
  await db.transaction(async (tx) => {
    const makeDefault = input.isDefault ?? (await tx.$count(programs)) === 0;
    if (makeDefault)
      await tx.update(programs).set({ isDefault: false }).where(eq(programs.isDefault, true));
    await tx.insert(programs).values({
      id,
      name: input.name,
      slug: input.slug ?? `${slugify(input.name)}-${id.slice(-6)}`,
      isDefault: makeDefault,
      destinationUrl: input.destinationUrl,
      description: input.description ?? null,
      ...rateColumns(input.rate),
      ...durationColumns(input.duration),
      holdDays: input.holdDays,
      attributionWindowDays: input.attributionWindowDays,
      discountBps: input.discount?.bps ?? null,
      couponDuration: input.discount?.duration ?? null,
      couponDurationMonths: input.discount?.months ?? null,
      stripeCouponId,
      endsAt: input.endsAt ?? null,
    });
    if (input.eligibleStripeProductIds.length > 0) {
      await tx.insert(programEligibleProducts).values(
        input.eligibleStripeProductIds.map((stripeProductId) => ({
          programId: id,
          stripeProductId,
        })),
      );
    }
    await recordAudit(tx, {
      type: "program.created",
      actorUserId,
      subjectType: "program",
      subjectId: id,
    });
  });
  return id;
}

/** Commission terms stay editable (they apply to later payments); discount terms do not. */
export async function updateProgram(
  db: Database,
  programId: string,
  input: Omit<ProgramInput, "discount" | "slug">,
  actorUserId: string | null,
) {
  assertValidRule(input.rate, input.duration, input.holdDays);
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(programs).where(eq(programs.id, programId));
    if (!existing) throw notFound("Program");
    if (input.isDefault) {
      await tx.update(programs).set({ isDefault: false }).where(eq(programs.isDefault, true));
    }
    await tx
      .update(programs)
      .set({
        name: input.name,
        destinationUrl: input.destinationUrl,
        description: input.description ?? null,
        ...rateColumns(input.rate),
        ...durationColumns(input.duration),
        holdDays: input.holdDays,
        attributionWindowDays: input.attributionWindowDays,
        endsAt: input.endsAt ?? null,
        ...(input.isDefault ? { isDefault: true } : {}),
      })
      .where(eq(programs.id, programId));
    await tx
      .delete(programEligibleProducts)
      .where(eq(programEligibleProducts.programId, programId));
    if (input.eligibleStripeProductIds.length > 0) {
      await tx
        .insert(programEligibleProducts)
        .values(
          input.eligibleStripeProductIds.map((stripeProductId) => ({ programId, stripeProductId })),
        );
    }
    await recordAudit(tx, {
      type: "program.updated",
      actorUserId,
      subjectType: "program",
      subjectId: programId,
    });
  });
}

export async function setProgramArchived(
  db: Database,
  programId: string,
  archived: boolean,
  actorUserId: string | null,
) {
  const [program] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!program) throw notFound("Program");
  if (archived && program.isDefault) {
    throw new ServiceError("default_program", "Choose another default program before archiving");
  }
  await db
    .update(programs)
    .set({ status: archived ? "archived" : "active" })
    .where(eq(programs.id, programId));
  await recordAudit(db, {
    type: archived ? "program.archived" : "program.restored",
    actorUserId,
    subjectType: "program",
    subjectId: programId,
  });
}
