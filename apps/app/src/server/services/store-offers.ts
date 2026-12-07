import { createId, isProgramOpen } from "@betterrewards/core";
import { GooglePlayApiError } from "@betterrewards/google-play";
import {
  AppStoreConnectApiError,
  type AppStoreConnectClient,
  type AppStoreIntroductoryOffer,
} from "@betterrewards/apple-iap";
import type {
  GooglePlayCatalogClient,
  GooglePlaySubscriptionProduct,
} from "@betterrewards/google-play";
import { eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  type AppleOfferDuration,
  appStoreOfferPlan,
  googlePlayOfferPlan,
  type ReferralDiscount,
  type StoreOfferPlan,
} from "../../lib/referral-discount";
import type { StoreClients } from "../billing/store-clients";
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
// selected:
//
// - Google Play: a developer-determined offer on the product's base plan (`br-<slug>-<bps>-<n>`),
//   one phase of the base plan's billing period with the program's percentage off, activated.
// - App Store: Pay As You Go introductory offers on the program's referral product, one per
//   territory, priced at the highest price point at or below the discounted price. Territories
//   where the referral product already has an introductory offer the instance did not create are
//   left alone and reported.
//
// What the instance creates is recorded in program_store_offers, so a change of terms, a
// deselected product, a removed discount or a closed program takes exactly that down again.

export type StoreOfferSyncDeps = {
  db: Database;
  clients: StoreClients;
  now: () => Date;
};

type StoreProductRow = typeof storeProducts.$inferSelect;
type OfferRow = typeof programStoreOffers.$inferSelect;

export type StoreOfferResult = {
  storeProductId: string;
  provider: "apple_iap" | "google_play";
  status: OfferRow["status"];
  message: string | null;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Why an offer is not live, for the admin: the UI words each code in the owner's language and
 * shows the store's own message under it. Plan reasons (`discount_forever`…) mean "not possible".
 */
export type StoreErrorCode =
  | "not_connected"
  | "permission"
  | "duration_unsupported"
  | "catalog_stale"
  | "referral_no_prices"
  | "no_territory"
  | "territories_failed"
  | "take_down_failed"
  | "rate_limited"
  | "store_unavailable"
  | "invalid_request"
  | "unknown"
  | Extract<StoreOfferPlan, { ok: false }>["reason"];

/** A failure the sync itself detects, with its code. */
class StoreSyncError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "StoreSyncError";
  }
}

/** The code for a failure: the sync's own, or one read from the store's answer. */
export function classifyStoreError(error: unknown): StoreErrorCode {
  if (error instanceof StoreSyncError) return error.code;
  const status =
    error instanceof AppStoreConnectApiError || error instanceof GooglePlayApiError
      ? error.status
      : null;
  const text = errorMessage(error);
  if (
    status === 401 ||
    status === 403 ||
    /does not have permission|NOT_AUTHORIZED|FORBIDDEN/i.test(text)
  ) {
    return "permission";
  }
  if (status === 429) return "rate_limited";
  if (status !== null && status >= 500) return "store_unavailable";
  if (/duration/i.test(text) && /not supported|does not match/i.test(text)) {
    return "duration_unsupported";
  }
  if (status === 400 || status === 404 || status === 409 || status === 422)
    return "invalid_request";
  return "unknown";
}

/** Google Play offer ids: lowercase letters, digits and hyphens, at most 63 characters. */
export function googlePlayOfferId(slug: string, bps: number, periods: number): string {
  const suffix = `-${bps}-${periods}`;
  const base = `br-${slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`
    .slice(0, 63 - suffix.length)
    .replace(/-+$/, "");
  return `${base}${suffix}`;
}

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
  discount_forever: "A discount without end cannot be given in the stores",
  unsupported_period: "The store reports no billing period this discount can follow",
  too_many_periods: "The store cannot discount this many billing periods",
};

/** Highest price point at or below `target` and below the regular price. */
export function pickPricePoint(
  points: readonly { id: string; customerPrice: string }[],
  regular: number,
  target: number,
): { id: string; price: number } | null {
  let best: { id: string; price: number } | null = null;
  for (const point of points) {
    const price = Number(point.customerPrice);
    if (!Number.isFinite(price) || price > target + 1e-9 || price >= regular) continue;
    if (!best || price > best.price) best = { id: point.id, price };
  }
  return best;
}

type Wanted = {
  selection: StoreProductRow;
  /** App Store: the referral product; Google Play: the product itself. */
  target: StoreProductRow | null;
};

async function removeOffer(
  deps: StoreOfferSyncDeps,
  row: OfferRow,
  reason: string,
): Promise<OfferRow["status"]> {
  try {
    if (row.provider === "google_play" && row.externalOfferId && row.targetProductId) {
      if (!deps.clients.google) {
        throw new StoreSyncError("not_connected", "Google Play is not connected");
      }
      const offer = await deps.clients.google.getOffer(
        row.targetProductId,
        row.targetBasePlanId ?? "",
        row.externalOfferId,
      );
      if (offer?.state === "ACTIVE") {
        await deps.clients.google.deactivateOffer(
          row.targetProductId,
          row.targetBasePlanId ?? "",
          row.externalOfferId,
        );
      }
    }
    if (row.provider === "apple_iap" && row.externalIds.length > 0) {
      if (!deps.clients.apple) {
        throw new StoreSyncError("not_connected", "The App Store Connect API key is not set");
      }
      await deleteAppleOffers(deps.clients.apple.client, row.externalIds);
    }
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

async function deleteAppleOffers(client: AppStoreConnectClient, ids: readonly string[]) {
  for (const id of ids) {
    try {
      await client.deleteIntroductoryOffer(id);
    } catch (error) {
      // Already gone (deleted in App Store Connect) is what we wanted.
      if (!(error instanceof AppStoreConnectApiError && error.status === 404)) throw error;
    }
  }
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

/** Creates (or confirms) the Play offer for one base plan. */
async function syncGoogle(
  google: GooglePlayCatalogClient,
  catalog: () => Promise<GooglePlaySubscriptionProduct[]>,
  slug: string,
  bps: number,
  plan: Extract<StoreOfferPlan, { ok: true }>,
  product: StoreProductRow,
) {
  const offerId = googlePlayOfferId(slug, bps, plan.periods);
  let offer = await google.getOffer(product.productId, product.basePlanId, offerId);
  if (!offer) {
    const basePlan = (await catalog())
      .find((sub) => sub.productId === product.productId)
      ?.basePlans.find((candidate) => candidate.basePlanId === product.basePlanId);
    if (!basePlan || basePlan.regionCodes.length === 0) {
      throw new StoreSyncError(
        "catalog_stale",
        "The base plan is no longer in Google Play, or is sold in no region",
      );
    }
    offer = await google.createDiscountOffer({
      productId: product.productId,
      basePlanId: product.basePlanId,
      offerId,
      regionsVersion: await google.getRegionsVersion(),
      regionCodes: basePlan.regionCodes,
      phase: {
        duration: plan.duration,
        recurrenceCount: plan.periods,
        relativeDiscount: bps / 10_000,
      },
      tags: ["betterrewards"],
    });
  }
  if (offer.state !== "ACTIVE") {
    await google.activateOffer(product.productId, product.basePlanId, offerId);
  }
  return offerId;
}

type AppleOutcome = {
  ids: string[];
  details: Record<string, unknown>;
  failed: { code: StoreErrorCode; message: string } | null;
};

/** Creates introductory offers on the referral product, one per territory it is sold in. */
async function syncApple(
  client: AppStoreConnectClient,
  bps: number,
  plan: Extract<StoreOfferPlan<AppleOfferDuration>, { ok: true }>,
  main: StoreProductRow,
  referral: StoreProductRow,
  today: string,
): Promise<AppleOutcome> {
  if (!referral.externalRef) {
    throw new StoreSyncError("catalog_stale", "Import the App Store catalog again");
  }
  const [prices, mainPrices, existing] = await Promise.all([
    client.listCurrentPrices(referral.externalRef, today),
    main.externalRef ? client.listCurrentPrices(main.externalRef, today) : Promise.resolve([]),
    client.listIntroductoryOffers(referral.externalRef),
  ]);
  if (prices.length === 0) {
    throw new StoreSyncError("referral_no_prices", "The referral product has no prices yet");
  }

  const live = (offer: AppStoreIntroductoryOffer) => !offer.endDate || offer.endDate >= today;
  const taken = new Set(
    existing.flatMap((offer) => (offer.territory && live(offer) ? [offer.territory] : [])),
  );
  const mainByTerritory = new Map(
    mainPrices.map((price) => [price.territory, price.customerPrice]),
  );
  const priceMismatch = prices
    .filter((price) => {
      const other = mainByTerritory.get(price.territory);
      return other !== undefined && Number(other) !== Number(price.customerPrice);
    })
    .map((price) => price.territory);

  const toPrice = prices.filter((price) => !taken.has(price.territory));
  const points = await client.listPricePoints(
    referral.externalRef,
    toPrice.map((price) => price.territory),
  );
  const pointsByTerritory = new Map<string, { id: string; customerPrice: string }[]>();
  for (const point of points) {
    const list = pointsByTerritory.get(point.territory) ?? [];
    list.push(point);
    pointsByTerritory.set(point.territory, list);
  }

  const ids: string[] = [];
  const noLowerPrice: string[] = [];
  const failedTerritories: string[] = [];
  let firstError: unknown = null;
  let minOff = Number.POSITIVE_INFINITY;
  let maxOff = 0;
  for (const price of toPrice) {
    const regular = Number(price.customerPrice);
    const point = pickPricePoint(
      pointsByTerritory.get(price.territory) ?? [],
      regular,
      regular * (1 - bps / 10_000),
    );
    if (!point) {
      noLowerPrice.push(price.territory);
      continue;
    }
    try {
      const created = await client.createIntroductoryOffer({
        subscriptionId: referral.externalRef,
        territory: price.territory,
        offerMode: "PAY_AS_YOU_GO",
        duration: plan.duration,
        numberOfPeriods: plan.periods,
        pricePointId: point.id,
      });
      ids.push(created.id);
      const off = regular > 0 ? Math.round((1 - point.price / regular) * 1000) / 10 : 0;
      minOff = Math.min(minOff, off);
      maxOff = Math.max(maxOff, off);
    } catch (error) {
      failedTerritories.push(price.territory);
      firstError ??= error;
    }
  }
  return {
    ids,
    failed:
      failedTerritories.length > 0
        ? {
            // Every territory failed the same way (say, a permission): that is the reason.
            code: ids.length === 0 ? classifyStoreError(firstError) : "territories_failed",
            message: `${failedTerritories.length} territories failed: ${errorMessage(firstError)}`,
          }
        : ids.length === 0
          ? { code: "no_territory", message: "No territory could be given the offer" }
          : null,
    details: {
      territories: ids.length,
      otherOffer: [...taken].toSorted(),
      noLowerPrice,
      failedTerritories,
      priceMismatch,
      percentOffRange: ids.length > 0 ? [minOff, maxOff] : null,
    },
  };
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
    .select({ selection: storeProducts, referral })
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
    for (const { selection, referral: target } of selections) {
      if (selection.provider === "apple_iap" && !target) continue;
      wanted.set(selection.id, {
        selection,
        target: selection.provider === "apple_iap" ? target : selection,
      });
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

  let googleCatalog: Promise<GooglePlaySubscriptionProduct[]> | null = null;
  const catalog = () => {
    if (!deps.clients.google) throw new Error("Google Play is not connected");
    googleCatalog ??= deps.clients.google.listSubscriptions();
    return googleCatalog;
  };
  const today = now.toISOString().slice(0, 10);

  const bps = program.discountBps ?? 0;
  // `wanted` is empty without a discount; this only satisfies the types.
  const terms = discount ?? { percentOff: 0, duration: "once" as const, months: null };
  for (const { selection, target } of wanted.values()) {
    const existing = rowFor.get(selection.id);
    const applePlan = appStoreOfferPlan(terms, target?.billingPeriod ?? null);
    const plan =
      selection.provider === "google_play"
        ? googlePlayOfferPlan(terms, selection.billingPeriod)
        : applePlan;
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
      const keepGoogle =
        plan.ok &&
        selection.provider === "google_play" &&
        existing.externalOfferId === googlePlayOfferId(program.slug, bps, plan.periods) &&
        existing.targetProductId === selection.productId &&
        existing.targetBasePlanId === selection.basePlanId;
      if (!keepGoogle) {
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
      if (selection.provider === "google_play") {
        if (!deps.clients.google) {
          throw new StoreSyncError("not_connected", "Google Play is not connected");
        }
        const offerId = await syncGoogle(
          deps.clients.google,
          catalog,
          program.slug,
          bps,
          plan,
          selection,
        );
        await record("active", { externalOfferId: offerId, externalIds: [], details: {} });
      } else {
        if (!deps.clients.apple) {
          throw new StoreSyncError(
            "not_connected",
            "Add an App Store Connect API key to manage introductory offers",
          );
        }
        if (!applePlan.ok) {
          throw new StoreSyncError(applePlan.reason, PLAN_MESSAGES[applePlan.reason]);
        }
        const outcome = await syncApple(
          deps.clients.apple.client,
          bps,
          applePlan,
          selection,
          target,
          today,
        );
        await record(outcome.failed ? "failed" : "active", {
          externalOfferId: null,
          externalIds: outcome.ids,
          details: outcome.failed
            ? { ...outcome.details, errorCode: outcome.failed.code }
            : outcome.details,
          message: outcome.failed?.message ?? null,
        });
      }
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
  provider: "apple_iap" | "google_play";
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
