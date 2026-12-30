import { storeOffers } from "../billing/connectors";
import {
  type CommissionDuration,
  type CommissionRate,
  createId,
  validateCommissionRule,
} from "@betterrewards/core";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { slugify } from "../../lib/links";
import { MAX_DISCOUNT_MONTHS } from "../../lib/referral-discount";
import type { Database, Executor } from "../db/index";
import {
  programWebProducts,
  programStoreProducts,
  programs,
  storeProducts,
  webProducts,
} from "../db/schema/index";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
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

/**
 * The customer discount: a percentage for the first payment ("once") or the first `months`
 * months ("repeating"), at most a year. Each store applies it per billing period: a yearly plan
 * gets its first year.
 */
const discountSchema = z
  .object({
    bps: z.number().int().min(1).max(10_000),
    duration: z.enum(["once", "repeating"]),
    months: z.number().int().min(1).max(MAX_DISCOUNT_MONTHS).nullable(),
  })
  .refine((d) => (d.duration === "repeating") === (d.months !== null), {
    message: "months is required for a repeating discount (and only then)",
  });

/**
 * App Store / Google Play products the program pays on and discounts. With `createOffer` (the
 * default) the instance makes the discount an offer: on the product itself (Google Play), or as
 * the introductory offer of the referral product referred customers buy (App Store; none without
 * one). Without it, in both stores, the referral product is one that already sells at the lower
 * price; without a referral product the product only earns commissions.
 */
const storeProductsSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(64),
      referralProductId: z.string().min(1).max(64).nullable().optional(),
      createOffer: z.boolean().optional(),
    }),
  )
  .max(200);

export const programInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** Shown on the join page and in partner directories. */
  description: z.string().trim().max(2000).nullable().optional(),
  /** Links and copy partners can use when promoting. */
  promoNotes: z.string().trim().max(4000).nullable().optional(),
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
  attributionModel: z.enum(["last_click", "first_click"]).optional(),
  discount: discountSchema.nullable(),
  /** Optional Apple StoreKit 2 Offer ID shared by all partners in this program. */
  appStoreOfferId: z.string().trim().max(128).nullable().optional(),
  /** Optional Google Play Developer-Determined Offer ID shared by all partners in this program. */
  googlePlayOfferId: z.string().trim().max(128).nullable().optional(),
  /** Short links send phone visitors to the owner's app once it is set up (default on). */
  appLinks: z.boolean().optional(),
  /** Offered to partner directories that read the Admin API (default off). */
  listed: z.boolean().optional(),
  /**
   * Products of the web catalog (Stripe `prod_…`, Paddle `pro_…`, Polar UUIDs, …): any provider's
   * id shape, checked against the imported catalog by `assertWebSelection`.
   */
  webProductIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,200}$/)).max(200),
  /** Omitted = none on create, unchanged on update. */
  storeProducts: storeProductsSchema.optional(),
  endsAt: z.coerce.date().nullable().optional(),
  isDefault: z.boolean().optional(),
});

export type ProgramInput = z.infer<typeof programInputSchema>;

/** The join-link slug: the owner's choice if free, otherwise readable with a short suffix. */
async function resolveSlug(db: Database, wanted: string | undefined, name: string, id: string) {
  const taken = async (slug: string) => (await db.$count(programs, eq(programs.slug, slug))) > 0;
  if (wanted) {
    if (await taken(wanted)) {
      throw new ServiceError("slug_taken", "Another program already uses this join link");
    }
    return wanted;
  }
  const base = slugify(name);
  return (await taken(base)) ? `${base}-${id.slice(-6)}` : base;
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

/** The discount limit for any caller, not only the validated API: at most a year. */
function assertValidDiscount(discount: ProgramInput["discount"] | undefined) {
  if (!discount) return;
  if ((discount.months ?? 1) > MAX_DISCOUNT_MONTHS) {
    throw new ServiceError(
      "invalid_discount",
      `A customer discount lasts at most ${MAX_DISCOUNT_MONTHS} months`,
    );
  }
}

export async function listPrograms(db: Database) {
  const rows = await db.select().from(programs).orderBy(asc(programs.createdAt));
  const [eligible, store] = await Promise.all([
    db.select().from(programWebProducts),
    db.select().from(programStoreProducts),
  ]);
  return rows.map((program) => ({
    ...program,
    webProductIds: eligible
      .filter((row) => row.programId === program.id)
      .map((row) => row.productId),
    storeProducts: store
      .filter((row) => row.programId === program.id)
      .map((row) => ({
        id: row.storeProductId,
        referralProductId: row.referralProductId,
        createOffer: row.createOffer,
      })),
  }));
}

type StoreSelection = z.infer<typeof storeProductsSchema>;

/** Web products a program pays on must be in the imported catalog. */
async function assertWebSelection(db: Executor, productIds: readonly string[]) {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return;
  const known = await db
    .select({ id: webProducts.id })
    .from(webProducts)
    .where(inArray(webProducts.id, ids));
  if (known.length !== ids.length) {
    throw new ServiceError(
      "unknown_web_product",
      "A selected product is not in the imported catalog; import it from your payment provider again",
    );
  }
}

/**
 * Checks the selection against the imported catalog: known products, and referral products that
 * are another subscription of the same store with the same billing period.
 */
async function assertStoreSelection(db: Executor, selection: StoreSelection) {
  const ids = [
    ...new Set(
      selection.flatMap((row) => [
        row.id,
        ...(row.referralProductId ? [row.referralProductId] : []),
      ]),
    ),
  ];
  if (ids.length === 0) return;
  const known = new Map(
    (await db.select().from(storeProducts).where(inArray(storeProducts.id, ids))).map((row) => [
      row.id,
      row,
    ]),
  );
  for (const row of selection) {
    const product = known.get(row.id);
    if (!product) throw new ServiceError("unknown_store_product", "Import the store catalog again");
    if (!row.referralProductId) continue;
    const referral = known.get(row.referralProductId);
    if (referral?.provider !== product.provider) {
      throw new ServiceError(
        "invalid_referral_product",
        "The referral product must be a product of the same store",
      );
    }
    // Google Play offers go on the product itself: there, another product is one already cheaper.
    if ((row.createOffer ?? true) && !storeOffers(product.provider).usesReferralProduct) {
      throw new ServiceError(
        "invalid_referral_product",
        "On Google Play, a referral product takes the place of the offer: set createOffer to false",
      );
    }
    if (referral.id === product.id) {
      throw new ServiceError(
        "invalid_referral_product",
        "The referral product must be a separate subscription: everyone can buy the product itself",
      );
    }
    if (referral.billingPeriod !== product.billingPeriod) {
      throw new ServiceError(
        "invalid_referral_product",
        "The referral product must bill over the same period as the product it stands in for",
      );
    }
  }
}

async function writeStoreSelection(db: Executor, programId: string, selection: StoreSelection) {
  await db.delete(programStoreProducts).where(eq(programStoreProducts.programId, programId));
  const unique = [...new Map(selection.map((row) => [row.id, row])).values()];
  if (unique.length === 0) return;
  await db.insert(programStoreProducts).values(
    unique.map((row) => ({
      programId,
      storeProductId: row.id,
      referralProductId: row.referralProductId ?? null,
      createOffer: row.createOffer ?? true,
    })),
  );
}

export async function getProgramBySlug(db: Database, slug: string) {
  const [program] = await db.select().from(programs).where(eq(programs.slug, slug));
  return program ?? null;
}

/**
 * Creates a program. With Stripe, a customer discount becomes a Stripe Coupon, created here with
 * the owner's key (Coupons: Write); Stripe coupons cannot be edited, so those terms are fixed
 * afterwards. Without Stripe, the discount is only shown on the app link page (the owner gives
 * the same offer in App Store Connect and Google Play) and stays editable; `ensureProgramCoupon`
 * makes the coupon when the program is saved after Stripe is connected.
 */
export async function createProgram(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  input: ProgramInput,
  actorUserId: string | null,
) {
  assertValidRule(input.rate, input.duration, input.holdDays);
  assertFutureEnd(input.endsAt, null);
  assertValidDiscount(input.discount);
  if (input.storeProducts) await assertStoreSelection(db, input.storeProducts);
  await assertWebSelection(db, input.webProductIds);
  const id = createId("prg");
  // Checked first: a Stripe coupon cannot be taken back if the insert then fails.
  const slug = await resolveSlug(db, input.slug, input.name, id);
  const couponId =
    input.discount && promotions
      ? await promotions.createCoupon({
          name: input.name,
          percentOff: input.discount.bps / 100,
          duration: input.discount.duration,
          durationInMonths: input.discount.months,
          appliesToProducts: input.webProductIds,
        })
      : null;

  await db.transaction(async (tx) => {
    const makeDefault = input.isDefault ?? (await tx.$count(programs)) === 0;
    if (makeDefault)
      await tx.update(programs).set({ isDefault: false }).where(eq(programs.isDefault, true));
    await tx.insert(programs).values({
      id,
      name: input.name,
      slug,
      isDefault: makeDefault,
      destinationUrl: input.destinationUrl,
      description: input.description ?? null,
      promoNotes: input.promoNotes ?? null,
      ...rateColumns(input.rate),
      ...durationColumns(input.duration),
      holdDays: input.holdDays,
      attributionWindowDays: input.attributionWindowDays,
      attributionModel: input.attributionModel ?? "last_click",
      discountBps: input.discount?.bps ?? null,
      couponDuration: input.discount?.duration ?? null,
      couponDurationMonths: input.discount?.months ?? null,
      couponId,
      appStoreOfferId: input.appStoreOfferId?.trim() || null,
      googlePlayOfferId: input.googlePlayOfferId?.trim() || null,
      appLinks: input.appLinks ?? true,
      listed: input.listed ?? true,
      endsAt: input.endsAt ?? null,
    });
    if (input.webProductIds.length > 0) {
      await tx.insert(programWebProducts).values(
        input.webProductIds.map((productId) => ({
          programId: id,
          productId,
        })),
      );
    }
    if (input.storeProducts?.length) await writeStoreSelection(tx, id, input.storeProducts);
    await recordAudit(tx, {
      type: "program.created",
      actorUserId,
      subjectType: "program",
      subjectId: id,
    });
  });
  return id;
}

/**
 * Gives a saved discount its coupon when the program was made before a provider that creates codes
 * was connected (the setup wizard asks for the program first). Returns true when it made one: the
 * program's approved partners then need their promotion codes.
 */
export async function ensureProgramCoupon(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  programId: string,
): Promise<boolean> {
  if (!promotions) return false;
  const [program] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!program?.discountBps || !program.couponDuration || program.couponId) return false;
  const products = await db
    .select({ id: programWebProducts.productId })
    .from(programWebProducts)
    .where(eq(programWebProducts.programId, programId));
  const couponId = await promotions.createCoupon({
    name: program.name,
    percentOff: program.discountBps / 100,
    duration: program.couponDuration,
    durationInMonths: program.couponDurationMonths,
    appliesToProducts: products.map((product) => product.id),
  });
  // Two saves at once: the first coupon stays, the other is never used.
  const saved = await db
    .update(programs)
    .set({ couponId })
    .where(and(eq(programs.id, programId), isNull(programs.couponId)))
    .returning({ id: programs.id });
  return saved.length > 0;
}

/** A new or changed end date must be in the future; an unchanged past one may stay. */
function assertFutureEnd(endsAt: Date | null | undefined, previous: Date | null) {
  if (!endsAt || endsAt.getTime() === previous?.getTime()) return;
  if (endsAt.getTime() <= Date.now()) {
    throw new ServiceError("invalid_end_date", "The end date must be in the future");
  }
}

/**
 * Commission terms stay editable (they apply to later payments). Discount terms stay editable
 * only without a Stripe coupon (`discount`; omitted = unchanged). A program with a coupon ignores
 * `discount` and keeps its product selection, because the coupon cannot be changed.
 */
export async function updateProgram(
  db: Database,
  programId: string,
  input: Omit<ProgramInput, "discount" | "slug"> & { discount?: ProgramInput["discount"] },
  actorUserId: string | null,
) {
  assertValidRule(input.rate, input.duration, input.holdDays);
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(programs).where(eq(programs.id, programId));
    if (!existing) throw notFound("Program");
    // A coupon's terms are fixed, so only a discount that would be applied is checked.
    if (!existing.couponId) assertValidDiscount(input.discount);
    assertFutureEnd(input.endsAt, existing.endsAt);
    if (existing.couponId) {
      const current = await tx
        .select({ id: programWebProducts.productId })
        .from(programWebProducts)
        .where(eq(programWebProducts.programId, programId));
      const before = new Set(current.map((row) => row.id));
      const after = new Set(input.webProductIds);
      if (before.size !== after.size || [...after].some((id) => !before.has(id))) {
        throw new ServiceError(
          "products_locked",
          "This program has a discount, so its products cannot change (Stripe coupons are immutable)",
        );
      }
    }
    if (input.isDefault) {
      await tx.update(programs).set({ isDefault: false }).where(eq(programs.isDefault, true));
    }
    await tx
      .update(programs)
      .set({
        name: input.name,
        destinationUrl: input.destinationUrl,
        description: input.description ?? null,
        promoNotes: input.promoNotes ?? null,
        ...rateColumns(input.rate),
        ...durationColumns(input.duration),
        holdDays: input.holdDays,
        attributionWindowDays: input.attributionWindowDays,
        ...(input.attributionModel ? { attributionModel: input.attributionModel } : {}),
        ...(input.appStoreOfferId !== undefined
          ? { appStoreOfferId: input.appStoreOfferId?.trim() || null }
          : {}),
        ...(input.googlePlayOfferId !== undefined
          ? { googlePlayOfferId: input.googlePlayOfferId?.trim() || null }
          : {}),
        ...(input.appLinks !== undefined ? { appLinks: input.appLinks } : {}),
        ...(input.listed !== undefined ? { listed: input.listed } : {}),
        ...(input.discount !== undefined && !existing.couponId
          ? {
              discountBps: input.discount?.bps ?? null,
              couponDuration: input.discount?.duration ?? null,
              couponDurationMonths: input.discount?.months ?? null,
            }
          : {}),
        endsAt: input.endsAt ?? null,
        ...(input.isDefault ? { isDefault: true } : {}),
      })
      .where(eq(programs.id, programId));
    if (input.storeProducts !== undefined) {
      await assertStoreSelection(tx, input.storeProducts);
      await writeStoreSelection(tx, programId, input.storeProducts);
    }
    await assertWebSelection(tx, input.webProductIds);
    await tx.delete(programWebProducts).where(eq(programWebProducts.programId, programId));
    if (input.webProductIds.length > 0) {
      await tx
        .insert(programWebProducts)
        .values(input.webProductIds.map((productId) => ({ programId, productId })));
    }
    await recordAudit(tx, {
      type: "program.updated",
      actorUserId,
      subjectType: "program",
      subjectId: programId,
    });
  });
}
