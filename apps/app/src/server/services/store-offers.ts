import { createId, isProgramOpen } from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ReferralDiscount, StoreOfferPlan } from "../../lib/referral-discount";
import { storeOffers } from "../billing/connectors";
import {
  classifyStoreError,
  errorMessage,
  type StoreApis,
  type StoreOfferRow,
  type StoreProductRow,
  StoreSyncError,
} from "../billing/store";
import type { Database } from "../db/index";
import {
  programStoreOffers,
  programStoreProducts,
  programs,
  storeProducts,
} from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "./audit";

// Mirrors each program's customer discount into the stores, for the products the program
// selected. How a store does it (which product the offer goes on, its plan, the API calls) is
// the store's own (`store` on its connector, `providers/<store>/store.ts`); this keeps the
// record: what the instance made is in program_store_offers, so a change of terms, a
// deselected product, a removed discount or a closed program takes exactly that down again.

export type StoreOfferSyncDeps = {
  db: Database;
  /** The connected stores' APIs (`resolveStoreApis`; fakes in tests). */
  apis: StoreApis;
  now: () => Date;
};

type OfferRow = StoreOfferRow;

export type StoreOfferResult = {
  storeProductId: string;
  provider: OfferRow["provider"];
  status: OfferRow["status"];
  message: string | null;
};

export { classifyStoreError, type StoreErrorCode } from "../billing/store";

/** The program's discount, or null when it gives none. */
function programDiscount(program: typeof programs.$inferSelect): ReferralDiscount | null {
  if (!program.discountBps || !program.couponDuration) return null;
  return {
    percentOff: program.discountBps / 100,
    duration: program.couponDuration,
    months: program.couponDurationMonths,
  };
}

const PLAN_MESSAGES: Record<Extract<StoreOfferPlan, { ok: false }>["reason"], string> = {
  unsupported_period: "The store reports no billing period this discount can follow",
  too_many_periods: "The store cannot discount this many billing periods",
};

type Wanted = {
  selection: StoreProductRow;
  /** Where the offer goes (see `StoreOffers.target`). */
  target: StoreProductRow | null;
};

/** The store's API, or why nothing can be done there. */
function apiFor(deps: StoreOfferSyncDeps, provider: OfferRow["provider"]) {
  const api = deps.apis[provider];
  if (!api) throw new StoreSyncError("not_connected", storeOffers(provider).notConnected);
  return api;
}

async function removeOffer(
  deps: StoreOfferSyncDeps,
  row: OfferRow,
  reason: string,
): Promise<OfferRow["status"]> {
  try {
    await apiFor(deps, row.provider).removeOffer(row);
  } catch (error) {
    await deps.db
      .update(programStoreOffers)
      .set({
        status: "failed",
        message: `Could not take the offer down: ${errorMessage(error)}`,
        details: {
          ...row.details,
          errorCode: "take_down_failed",
          cause: classifyStoreError(error),
        },
      })
      .where(eq(programStoreOffers.id, row.id));
    return "failed";
  }
  await deps.db
    .update(programStoreOffers)
    .set({
      status: "removed",
      externalIds: [],
      message: reason,
      syncedAt: deps.now(),
    })
    .where(eq(programStoreOffers.id, row.id));
  return "removed";
}

async function upsertRow(
  deps: StoreOfferSyncDeps,
  programId: string,
  selection: StoreProductRow,
  existing: OfferRow | undefined,
  values: Partial<typeof programStoreOffers.$inferInsert>,
) {
  if (existing) {
    await deps.db
      .update(programStoreOffers)
      .set(values)
      .where(eq(programStoreOffers.id, existing.id));
    return;
  }
  await deps.db.insert(programStoreOffers).values({
    id: createId("sto"),
    programId,
    storeProductId: selection.id,
    provider: selection.provider,
    ...values,
  });
}

/**
 * Brings the stores in line with a program: creates the offers its selected products should
 * have, and takes down those it should no longer have.
 */
export async function syncProgramStoreOffers(
  deps: StoreOfferSyncDeps,
  programId: string,
): Promise<StoreOfferResult[]> {
  const { db } = deps;
  const [program] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!program) return [];
  const now = deps.now();
  const referral = alias(storeProducts, "referral_product");
  const selections = await db
    .select({
      selection: storeProducts,
      referral,
      createOffer: programStoreProducts.createOffer,
    })
    .from(programStoreProducts)
    .innerJoin(storeProducts, eq(storeProducts.id, programStoreProducts.storeProductId))
    .leftJoin(referral, eq(referral.id, programStoreProducts.referralProductId))
    .where(eq(programStoreProducts.programId, programId));
  const rows = await db
    .select()
    .from(programStoreOffers)
    .where(eq(programStoreOffers.programId, programId));
  const rowFor = new Map(rows.map((row) => [row.storeProductId, row]));

  const discount = programDiscount(program);
  const open = isProgramOpen({ status: program.status, endsAt: program.endsAt }, now);
  const wanted = new Map<string, Wanted>();
  if (discount && open) {
    for (const { selection, referral: target, createOffer } of selections) {
      if (!createOffer) continue;
      const offerTarget = storeOffers(selection.provider).target(selection, target);
      if (!offerTarget) continue;
      wanted.set(selection.id, { selection, target: offerTarget });
    }
  }

  const results: StoreOfferResult[] = [];
  // Offers no longer wanted come down first.
  for (const row of rows) {
    if (wanted.has(row.storeProductId) || row.status === "removed") continue;
    const reason = !open
      ? "The program is closed"
      : !discount
        ? "The program has no customer discount"
        : "The product is no longer discounted by this program";
    const hasExternal = Boolean(row.externalOfferId) || row.externalIds.length > 0;
    const status = hasExternal ? await removeOffer(deps, row, reason) : "removed";
    if (!hasExternal) {
      await db
        .update(programStoreOffers)
        .set({ status: "removed", message: reason, syncedAt: now })
        .where(eq(programStoreOffers.id, row.id));
    }
    results.push({
      storeProductId: row.storeProductId,
      provider: row.provider,
      status,
      message: reason,
    });
  }

  const today = now.toISOString().slice(0, 10);

  const bps = program.discountBps ?? 0;
  // `wanted` is empty without a discount; this only satisfies the types.
  const terms = discount ?? { percentOff: 0, duration: "once" as const, months: null };
  for (const { selection, target } of wanted.values()) {
    const existing = rowFor.get(selection.id);
    const offers = storeOffers(selection.provider);
    const plan = offers.plan(terms, selection, target);
    const record = async (status: OfferRow["status"], values: Partial<OfferRow>) => {
      await upsertRow(deps, programId, selection, existing, {
        status,
        discountBps: bps,
        discountPeriods: plan.ok ? plan.periods : null,
        targetProductId: target?.productId ?? null,
        targetBasePlanId: target?.basePlanId ?? null,
        syncedAt: now,
        message: null,
        ...values,
      });
      results.push({
        storeProductId: selection.id,
        provider: selection.provider,
        status,
        message: values.message ?? null,
      });
    };

    const sameTerms =
      existing?.status === "active" &&
      existing.discountBps === bps &&
      plan.ok &&
      existing.discountPeriods === plan.periods &&
      existing.targetProductId === (target?.productId ?? null) &&
      existing.targetBasePlanId === (target?.basePlanId ?? null);
    if (sameTerms) {
      results.push({
        storeProductId: selection.id,
        provider: selection.provider,
        status: "active",
        message: existing.message,
      });
      continue;
    }

    // Whatever was made for other terms goes before the new offer is made.
    if (existing && (existing.externalOfferId || existing.externalIds.length > 0)) {
      const keep =
        plan.ok &&
        (offers.stillCurrent?.(existing, { programSlug: program.slug, bps, plan, selection }) ??
          false);
      if (!keep) {
        const status = await removeOffer(deps, existing, "Replaced by new terms");
        if (status === "failed") {
          results.push({
            storeProductId: selection.id,
            provider: selection.provider,
            status,
            message: "Could not take the previous offer down",
          });
          continue;
        }
        existing.externalOfferId = null;
        existing.externalIds = [];
      }
    }

    if (!plan.ok) {
      await record("unsupported", {
        message: PLAN_MESSAGES[plan.reason],
        externalOfferId: null,
        details: { errorCode: plan.reason },
      });
      continue;
    }
    if (!target) continue;

    try {
      const outcome = await apiFor(deps, selection.provider).createOffer({
        programSlug: program.slug,
        bps,
        plan,
        selection,
        target,
        today,
      });
      await record(outcome.failed ? "failed" : "active", {
        externalOfferId: outcome.externalOfferId,
        externalIds: outcome.externalIds,
        details: outcome.failed
          ? { ...outcome.details, errorCode: outcome.failed.code }
          : outcome.details,
        message: outcome.failed?.message ?? null,
      });
    } catch (error) {
      await record("failed", {
        message: errorMessage(error),
        details: { errorCode: classifyStoreError(error) },
      });
    }
  }

  if (results.some((result) => result.status !== "active")) {
    await recordAudit(db, {
      type: "store.offers_synced",
      actorUserId: null,
      subjectType: "program",
      subjectId: programId,
      data: {
        results: results.map((result) => ({ provider: result.provider, status: result.status })),
      },
    });
  }
  return results;
}

/** Queues an offer sync when the program has store products or offers to bring in line. */
export async function enqueueStoreOfferSync(db: Database, jobs: JobSender, programId: string) {
  const [selected, offered] = await Promise.all([
    db.$count(programStoreProducts, eq(programStoreProducts.programId, programId)),
    db.$count(programStoreOffers, eq(programStoreOffers.programId, programId)),
  ]);
  if (selected === 0 && offered === 0) return false;
  await jobs.send(
    QUEUES.storeOfferSync,
    { programId },
    { singletonKey: `store-offers:${programId}` },
  );
  return true;
}

export type StoreOfferView = {
  programId: string;
  storeProductId: string;
  provider: "app_store" | "google_play";
  status: OfferRow["status"];
  targetProductId: string | null;
  externalOfferId: string | null;
  discountBps: number | null;
  discountPeriods: number | null;
  message: string | null;
  /** Why it is not live (see StoreErrorCode); null when it is. */
  errorCode: string | null;
  syncedAt: Date | null;
  /** App Store: territories with the offer, and those left out and why. */
  territories: number | null;
  otherOffer: string[];
  noLowerPrice: string[];
  priceMismatch: string[];
  /** App Store: the smallest and largest actual percentage off across territories. */
  percentOffRange: [number, number] | null;
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Offers per program for the admin: what each selected product has in its store. */
export async function listStoreOffers(db: Database): Promise<StoreOfferView[]> {
  const rows = await db.select().from(programStoreOffers);
  return rows.map((row) => {
    const range = row.details.percentOffRange;
    return {
      programId: row.programId,
      storeProductId: row.storeProductId,
      provider: row.provider,
      status: row.status,
      targetProductId: row.targetProductId,
      externalOfferId: row.externalOfferId,
      discountBps: row.discountBps,
      discountPeriods: row.discountPeriods,
      message: row.message,
      errorCode:
        row.status === "failed" || row.status === "unsupported"
          ? typeof row.details.errorCode === "string"
            ? row.details.errorCode
            : "unknown"
          : null,
      syncedAt: row.syncedAt,
      territories: typeof row.details.territories === "number" ? row.details.territories : null,
      otherOffer: strings(row.details.otherOffer),
      noLowerPrice: strings(row.details.noLowerPrice),
      priceMismatch: strings(row.details.priceMismatch),
      percentOffRange:
        Array.isArray(range) && typeof range[0] === "number" && typeof range[1] === "number"
          ? [range[0], range[1]]
          : null,
    };
  });
}
