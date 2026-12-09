import { STORE_PROVIDERS } from "../billing/store";
import type {
  AttributionPartner,
  CommissionDuration,
  CommissionRate,
  PartnerOverride,
  PartnerStatus,
  ProgramTerms,
} from "@betterrewards/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Executor } from "../db/index";
import {
  partnerOverrides,
  partners,
  programWebProducts,
  programStoreProducts,
  programs,
  storeProducts,
} from "../db/schema/index";

type ProgramRow = typeof programs.$inferSelect;
type OverrideRow = typeof partnerOverrides.$inferSelect;

function rateOf(row: {
  rateType: "percent" | "flat" | null;
  rateBps: number | null;
  rateAmount: number | null;
  rateCurrency: string | null;
}): CommissionRate | undefined {
  if (row.rateType === "percent" && row.rateBps !== null)
    return { type: "percent", bps: row.rateBps };
  if (row.rateType === "flat" && row.rateAmount !== null && row.rateCurrency) {
    return { type: "flat", amount: row.rateAmount, currency: row.rateCurrency };
  }
  return undefined;
}

function durationOf(row: {
  durationKind: "first_payment" | "fixed_months" | "lifetime" | null;
  durationMonths: number | null;
}): CommissionDuration | undefined {
  if (row.durationKind === "fixed_months" && row.durationMonths !== null) {
    return { kind: "fixed_months", months: row.durationMonths };
  }
  if (row.durationKind === "first_payment" || row.durationKind === "lifetime") {
    return { kind: row.durationKind };
  }
  return undefined;
}

/** Columns for a CommissionRate/Duration (the inverse of rateOf/durationOf). */
export function rateColumns(rate: CommissionRate) {
  return rate.type === "percent"
    ? { rateType: "percent" as const, rateBps: rate.bps, rateAmount: null, rateCurrency: null }
    : {
        rateType: "flat" as const,
        rateBps: null,
        rateAmount: rate.amount,
        rateCurrency: rate.currency.toLowerCase(),
      };
}

export function durationColumns(duration: CommissionDuration) {
  return {
    durationKind: duration.kind,
    durationMonths: duration.kind === "fixed_months" ? duration.months : null,
  };
}

export function programTermsFromRow(row: ProgramRow, eligibleProductIds: string[]): ProgramTerms {
  const rate = rateOf(row);
  const duration = durationOf(row);
  if (!rate || !duration) throw new Error(`Program ${row.id} has inconsistent commission terms`);
  return {
    rate,
    duration,
    holdDays: row.holdDays,
    attributionWindowDays: row.attributionWindowDays,
    eligibleProductIds,
  };
}

export function overrideFromRow(row: OverrideRow | undefined): PartnerOverride | null {
  if (!row) return null;
  const override: PartnerOverride = {};
  const rate = rateOf(row);
  const duration = durationOf(row);
  if (rate) override.rate = rate;
  if (duration) override.duration = duration;
  if (row.holdDays !== null) override.holdDays = row.holdDays;
  return Object.keys(override).length > 0 ? override : null;
}

export type PartnerTerms = {
  partnerId: string;
  status: PartnerStatus;
  programId: string;
  program: ProgramTerms;
  override: PartnerOverride | null;
};

/** Loads a partner with their program's terms and their own override. */
export async function loadPartnerTerms(
  db: Executor,
  partnerId: string,
): Promise<PartnerTerms | null> {
  const [row] = await db
    .select({ partner: partners, program: programs, override: partnerOverrides })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .leftJoin(partnerOverrides, eq(partnerOverrides.partnerId, partners.id))
    .where(eq(partners.id, partnerId));
  if (!row) return null;
  const eligible = await db
    .select({ id: programWebProducts.productId })
    .from(programWebProducts)
    .where(eq(programWebProducts.programId, row.program.id));
  return {
    partnerId: row.partner.id,
    status: row.partner.status,
    programId: row.program.id,
    program: programTermsFromRow(
      row.program,
      eligible.map((e) => e.id),
    ),
    override: overrideFromRow(row.override ?? undefined),
  };
}

/** Status and attribution window per partner, for core's decideAttribution. */
export async function loadAttributionPartners(
  db: Executor,
  partnerIds: string[],
): Promise<Map<string, AttributionPartner>> {
  const ids = [...new Set(partnerIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: partners.id,
      status: partners.status,
      windowDays: programs.attributionWindowDays,
      programStatus: programs.status,
      programEndsAt: programs.endsAt,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(inArray(partners.id, ids));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        status: row.status,
        attributionWindowDays: row.windowDays,
        program: { status: row.programStatus, endsAt: row.programEndsAt },
      },
    ]),
  );
}

/**
 * Whether a store purchase of `productId` earns under the program: yes when the program selected
 * no products of that store (as before the catalog), otherwise only for a selected product or
 * its App Store referral product. RevenueCat purchases are not filtered.
 */
export async function storeProductEligible(
  db: Executor,
  programId: string,
  provider: string,
  productId: string,
): Promise<boolean> {
  const store = STORE_PROVIDERS.find((candidate) => candidate === provider);
  if (!store) return true;
  const selected = await db
    .select({
      productId: storeProducts.productId,
      referralProductId: programStoreProducts.referralProductId,
    })
    .from(programStoreProducts)
    .innerJoin(storeProducts, eq(storeProducts.id, programStoreProducts.storeProductId))
    .where(and(eq(programStoreProducts.programId, programId), eq(storeProducts.provider, store)));
  if (selected.length === 0) return true;
  if (selected.some((row) => row.productId === productId)) return true;
  const referralIds = selected
    .map((row) => row.referralProductId)
    .filter((id): id is string => Boolean(id));
  if (referralIds.length === 0) return false;
  const referrals = await db
    .select({ productId: storeProducts.productId })
    .from(storeProducts)
    .where(inArray(storeProducts.id, referralIds));
  return referrals.some((row) => row.productId === productId);
}
