import { STORE_PROVIDERS } from "../billing/store";
import {
  layerOverrides,
  resolveCommissionRule,
  type AttributionPartner,
  type CommissionDuration,
  type CommissionRate,
  type PartnerOverride,
  type PartnerStatus,
  type ProgramTerms,
} from "@betterrewards/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Executor } from "../db/index";
import {
  partnerGroups,
  partnerOverrides,
  partners,
  programWebProducts,
  programStoreProducts,
  programs,
  storeProducts,
} from "../db/schema/index";

type ProgramRow = typeof programs.$inferSelect;

/** The terms columns `partner_overrides` and `partner_groups` share. */
type TermsColumnsRow = {
  rateType: "percent" | "flat" | null;
  rateBps: number | null;
  rateAmount: number | null;
  rateCurrency: string | null;
  durationKind: "first_payment" | "fixed_months" | "lifetime" | null;
  durationMonths: number | null;
  holdDays: number | null;
};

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

export function overrideFromRow(row: TermsColumnsRow | undefined): PartnerOverride | null {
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

/**
 * Loads a partner with their program's terms and their layered override: their own terms over
 * their group's, field by field (`layerOverrides`). This stays the only terms read for
 * calculation, so `planEarning` needs no change. The group only ever joins within the
 * partner's own program.
 */
export async function loadPartnerTerms(
  db: Executor,
  partnerId: string,
): Promise<PartnerTerms | null> {
  const [row] = await db
    .select({
      partner: partners,
      program: programs,
      override: partnerOverrides,
      group: partnerGroups,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .leftJoin(partnerOverrides, eq(partnerOverrides.partnerId, partners.id))
    .leftJoin(
      partnerGroups,
      and(eq(partnerGroups.id, partners.groupId), eq(partnerGroups.programId, partners.programId)),
    )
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
    override: layerOverrides(
      overrideFromRow(row.group ?? undefined),
      overrideFromRow(row.override ?? undefined),
    ),
  };
}

/**
 * A program's terms columns with a membership's terms in force applied, for pages that
 * describe a program a partner has joined. Without resolved terms (an open program) the
 * program's own columns stand.
 */
export function effectiveProgramColumns(
  program: ProgramRow,
  terms: { rate: CommissionRate; duration: CommissionDuration; holdDays: number } | undefined,
) {
  if (!terms) {
    return {
      rateType: program.rateType,
      rateBps: program.rateBps,
      rateAmount: program.rateAmount,
      rateCurrency: program.rateCurrency,
      durationKind: program.durationKind,
      durationMonths: program.durationMonths,
      holdDays: program.holdDays,
    };
  }
  return {
    ...rateColumns(terms.rate),
    ...durationColumns(terms.duration),
    holdDays: terms.holdDays,
  };
}

export type EffectiveTerms = {
  partnerId: string;
  programId: string;
  rate: CommissionRate;
  duration: CommissionDuration;
  holdDays: number;
};

/**
 * The terms in force for each partner: program, then their group, then their own. One query
 * for any number of partners (never one per row), for everything that tells a partner their
 * own rate — the portal, onboarding's joined programs, the approval email. The result carries
 * no group id or name, so it is safe to show a partner as it stands.
 */
export async function effectiveTerms(
  db: Executor,
  partnerIds: readonly string[],
): Promise<Map<string, EffectiveTerms>> {
  const ids = [...new Set(partnerIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      partnerId: partners.id,
      programId: partners.programId,
      program: programs,
      override: partnerOverrides,
      group: partnerGroups,
    })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .leftJoin(partnerOverrides, eq(partnerOverrides.partnerId, partners.id))
    .leftJoin(
      partnerGroups,
      and(eq(partnerGroups.id, partners.groupId), eq(partnerGroups.programId, partners.programId)),
    )
    .where(inArray(partners.id, ids));
  return new Map(
    rows.map((row) => {
      const rule = resolveCommissionRule(
        programTermsFromRow(row.program, []),
        layerOverrides(
          overrideFromRow(row.group ?? undefined),
          overrideFromRow(row.override ?? undefined),
        ),
      );
      return [
        row.partnerId,
        { partnerId: row.partnerId, programId: row.programId, ...rule },
      ] as const;
    }),
  );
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
 * the referral product customers buy instead. RevenueCat purchases are not filtered.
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
