import { convertMinorUnits, createId, DISPLAY_CURRENCIES } from "@betterrewards/core";
import { upsertProductSchema } from "@betterrewards/protocol";
import { createServerFn } from "@tanstack/react-start";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  ANALYTICS_RANGES,
  type AnalyticsDays,
  analyticsPrograms,
  analyticsReport,
} from "../services/analytics";
import { adminChecklist, listAuditEvents, listConversions } from "../services/insights";
import {
  disconnectAppleIapConfig,
  getAppleIapPublicView,
  readAppleIapConfig,
  saveAppleIapConfig,
  testAppleIapConnection,
} from "../billing/providers/apple-iap/config";
import {
  listBillingProviderEvents,
  syncAppleNotificationHistory,
} from "../billing/providers/apple-iap/process";
import { syncGooglePlayReconciliation } from "../billing/providers/google-play/process";
import {
  disconnectGooglePlayConfig,
  getGooglePlayPublicView,
  readGooglePlayConfig,
  saveGooglePlayConfig,
  testGooglePlayConnection,
} from "../billing/providers/google-play/config";
import { getAppLinkSettings, saveAppLinkSettings } from "../services/app-links";
import { getAppStoreListing, syncAppStoreListing } from "../services/store-info";
import { readBillingPlatforms, saveBillingPlatforms } from "../billing/platforms";
import {
  disconnectRevenueCatConfig,
  getRevenueCatPublicView,
  saveRevenueCatConfig,
} from "../billing/providers/revenuecat/config";
import { requireOwner, requireStaff } from "../auth/session.server";
import { getContext, getStripe, invalidateStripe, stripeWebhookUrl } from "../context";
import { createStripeAccount } from "../billing/providers/stripe/account";
import { createStripeClient } from "../billing/providers/stripe/gateway";
import {
  saveStripeApiKey,
  saveStripeWebhookSecret,
  stripeConnectionView,
} from "../billing/providers/stripe/setup";
import {
  addLegacyParams,
  checkShortLink,
  getLinkSettings,
  saveOutboundDomains,
  saveShortLinkTemplate,
} from "../services/link-settings";
import { brandLogos, settings, users, webhookEndpoints } from "../db/schema/index";
import { QUEUES } from "../queue";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { isPublicHttpsUrl } from "../url-safety";
import {
  programCodeIssues,
  queueProgramEndedEmails,
  setProgramArchived,
} from "../services/program-lifecycle";
import { recordAudit } from "../services/audit";
import { isOwnBrandLogoUrl } from "../services/branding";
import { payeeCurrency, readDisplayCurrency } from "../services/exchange-rates";
import { getPayeeDetails, payeeDetailsByUser } from "../services/payees";
import { getAdminOnboardingStatus, getPartnerProfile } from "../services/onboarding";
import { getJobsHealth } from "../services/jobs-health";
import { checkStripe, importCatalog } from "../services/catalog";
import { importStoreCatalog, listStoreProducts } from "../services/store-catalog";
import { enqueueStoreOfferSync, listStoreOffers } from "../services/store-offers";
import { resolveStoreClients } from "../billing/store-clients";
import {
  type AppleNotificationCheck,
  checkAppleNotificationUrls,
  listAppleApps,
} from "../billing/providers/apple-iap/setup";
import { installCheckCode } from "../services/install";
import { invitePartners } from "../services/invites";
import { enqueueNetworkSync, networkInUse } from "../services/network";
import { notFound } from "@tanstack/react-router";
import { ServiceError } from "../services/errors";
import { approveEntryNow, voidEntry } from "../services/ledger";
import {
  addReferralCode,
  createPartner,
  ensurePromotionCode,
  mapPromotionCode,
  setPartnerOverride,
  setPartnerStatus,
} from "../services/partners";
import {
  createPayoutBatch,
  markBatchPaid,
  markPayoutFailed,
  markPayoutPaid,
  payoutPreview,
  queueMissingMethodEmails,
} from "../services/payouts";
import {
  disconnectPayoutProvider,
  generateAndSaveWiseScaKey,
  getPayoutProvidersView,
  savePayPalConfig,
  saveWiseConfig,
} from "../payout-providers/config";
import {
  executeBatchViaProvider,
  syncSubmittedPayouts,
  testPayoutProviderConnection,
} from "../payout-providers/service";
import {
  createProgram,
  listPrograms,
  programInputSchema,
  updateProgram,
} from "../services/programs";
import {
  adminOverview,
  countActivePartners,
  countPendingNetworkApplications,
  countPendingPartners,
  countUnpaidPayouts,
  getSettings,
  listCatalog,
  listEntries,
  listPartners,
  listPayoutBatches,
  listStripeEvents,
  listWebhooks,
  partnerDetail,
  payableSummary,
} from "../services/queries";
import { endpointSecret, OUTBOUND_EVENT_TYPES, sendTestWebhook } from "../services/webhooks";
import { HANDLED_STRIPE_EVENTS } from "@betterrewards/core";

const analyticsQuerySchema = z.object({
  days: z.coerce
    .number()
    .refine((value): value is AnalyticsDays => ANALYTICS_RANGES.some((days) => days === value))
    .default(30),
  program: z.string().max(64).optional(),
});

export const getAnalyticsFn = createServerFn({ method: "GET" })
  .validator(analyticsQuerySchema)
  .handler(async ({ data }) => {
    await requireStaff();
    const { db } = getContext();
    const [report, programOptions] = await Promise.all([
      analyticsReport(db, { days: data.days, now: new Date(), programId: data.program }),
      analyticsPrograms(db),
    ]);
    return { report, programs: programOptions };
  });

export const getConversionsFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      program: z.string().max(64).optional(),
      state: z.enum(["pending", "approved", "paid", "void"]).optional(),
      limit: z.coerce.number().int().min(1).max(1000).default(200),
    }),
  )
  .handler(async ({ data }) => {
    await requireStaff();
    const { db } = getContext();
    const [rows, programOptions] = await Promise.all([
      listConversions(db, {
        programId: data.program,
        state: data.state,
        limit: data.limit + 1,
      }),
      analyticsPrograms(db),
    ]);
    return {
      conversions: rows.slice(0, data.limit),
      hasMore: rows.length > data.limit,
      programs: programOptions,
    };
  });

export const getAuditLogFn = createServerFn({ method: "GET" })
  .validator(z.object({ type: z.string().max(64).optional() }))
  .handler(async ({ data }) => {
    await requireStaff();
    return listAuditEvents(getContext().db, { type: data.type });
  });

// Server functions behind the admin UI (owner and admins). Each one checks the session.

const id = z.object({ id: z.string().min(1).max(64) });

const rateSchema = programInputSchema.shape.rate;
const durationSchema = programInputSchema.shape.duration;

export const getOverview = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const { db, env } = getContext();
  const { account } = await getStripe();
  const now = new Date();
  const [overview, checklist, report, readiness, payoutStats, jobsHealth] = await Promise.all([
    adminOverview(db, now),
    adminChecklist(db),
    analyticsReport(db, { days: 30, now }),
    getAdminOnboardingStatus(db, env),
    payoutPreview(db),
    getJobsHealth(db),
  ]);
  return {
    ...overview,
    jobsHealth,
    payoutReadyCount: new Set(payoutStats.ready.map((row) => row.partnerId)).size,
    payoutBlockedCount: new Set(payoutStats.missingMethod.map((row) => row.partnerId)).size,
    checklist,
    readiness: {
      stripeDone: readiness.stripeDone,
      appleDone: readiness.appleDone,
      googlePlayDone: readiness.googlePlayDone,
      revenueCatDone: readiness.revenueCatDone,
      billingDone: readiness.billingDone,
      installDone: readiness.installDone,
      attributionDone: readiness.attributionDone,
      mobileEventsDone: readiness.mobileEventsDone,
      launchReady: readiness.launchReady,
    },
    stripeConnected: account !== null,
    appleConnected: readiness.appleDone,
    googlePlayConnected: readiness.googlePlayDone,
    revenueCatConnected: readiness.revenueCatDone,
    topPartners: report.byPartner
      .filter((partner) => partner.clicks > 0 || partner.customers > 0)
      .slice(0, 5),
  };
});

// --- Partners ----------------------------------------------------------------------------------

export const getPartners = createServerFn({ method: "GET" })
  .validator(
    z.object({
      status: z.enum(["pending", "approved", "rejected", "suspended"]).optional(),
      program: z.string().max(64).optional(),
      q: z.string().max(120).optional(),
    }),
  )
  .handler(async ({ data }) => {
    await requireStaff();
    const db = getContext().db;
    const [partners, programs, networkPending] = await Promise.all([
      listPartners(db, { status: data.status, programId: data.program, query: data.q }),
      listPrograms(db),
      countPendingNetworkApplications(db),
    ]);
    return {
      partners,
      programs: programs.map((p) => ({ id: p.id, name: p.name, status: p.status })),
      networkPending,
    };
  });

export const getPartner = createServerFn({ method: "GET" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    const detail = await partnerDetail(ctx.db, data.id);
    // The router's not-found: the not-found page with HTTP 404, not an error page.
    if (!detail) throw notFound();
    const [payee, profile] = detail.partner.userId
      ? await Promise.all([
          getPayeeDetails(
            ctx.db,
            [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET],
            detail.partner.userId,
          ),
          getPartnerProfile(ctx.db, detail.partner.userId),
        ])
      : [null, null];
    const { shortLinkTemplate } = await getLinkSettings(ctx.db);
    return {
      ...detail,
      payee,
      profile,
      trackingDomain: ctx.env.TRACKING_DOMAIN ?? null,
      shortLinkTemplate,
    };
  });

export const createPartnerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().trim().min(1).max(120),
      email: z.email(),
      programId: z.string().min(1),
      externalId: z.string().trim().max(128).nullable(),
      approve: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const partnerId = await createPartner(
      ctx.db,
      (await getStripe()).account,
      { ...data, externalId: data.externalId || null },
      user.id,
    );
    if (data.approve) {
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "partner_approved", partnerId },
        { singletonKey: `approved:${partnerId}` },
      );
    }
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return partnerId;
  });

/** Emails people the join link of a program. One person per line. */
export const invitePartnersFn = createServerFn({ method: "POST" })
  .validator(z.object({ programId: z.string().min(1), text: z.string().min(1).max(20_000) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.partnerInvite, user.id);
    if (!limit.allowed) {
      throw new ServiceError("rate_limited", "Too many invite batches; try again later", 429);
    }
    return invitePartners(ctx.db, ctx.jobs, { ...data, actorUserId: user.id });
  });

export const setPartnerStatusFn = createServerFn({ method: "POST" })
  .validator(
    id.extend({
      status: z.enum(["approved", "rejected", "suspended"]),
      reason: z.string().trim().max(500).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    await setPartnerStatus(ctx.db, (await getStripe()).account, data.id, data.status, user.id, {
      reason: data.reason ?? null,
    });
    if (data.status === "approved") {
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "partner_approved", partnerId: data.id },
        { singletonKey: `approved:${data.id}` },
      );
    }
    if (data.status === "rejected") {
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "partner_rejected", partnerId: data.id },
        { singletonKey: `rejected:${data.id}` },
      );
    }
    await enqueueNetworkSync(ctx.db, ctx.jobs);
  });

export const setPartnerOverrideFn = createServerFn({ method: "POST" })
  .validator(
    id.extend({
      rate: rateSchema.nullable(),
      duration: durationSchema.nullable(),
      holdDays: z.number().int().min(0).max(365).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    await setPartnerOverride(getContext().db, data.id, data, user.id);
  });

export const addReferralCodeFn = createServerFn({ method: "POST" })
  .validator(id.extend({ code: z.string().min(2).max(63) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    return addReferralCode(getContext().db, data.id, data.code, user.id);
  });

export const mapPromotionCodeFn = createServerFn({ method: "POST" })
  .validator(id.extend({ stripePromotionCodeId: z.string().regex(/^promo_[A-Za-z0-9]+$/) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    await mapPromotionCode(
      ctx.db,
      (await getStripe()).account,
      data.id,
      data.stripePromotionCodeId,
      user.id,
    );
  });

export const createPromotionCodeFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    const result = await ensurePromotionCode(ctx.db, (await getStripe()).account, data.id);
    if (!result) {
      throw new ServiceError(
        "not_available",
        "The partner must be approved and the program must have a discount (and Stripe connected)",
      );
    }
    return result;
  });

// --- Programs ----------------------------------------------------------------------------------

export const getPrograms = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  const [programs, catalog, codeIssues] = await Promise.all([
    listPrograms(ctx.db),
    listCatalog(ctx.db),
    programCodeIssues(ctx.db, new Date()),
  ]);
  const [store, offers, stores] = await Promise.all([
    listStoreProducts(ctx.db),
    listStoreOffers(ctx.db),
    storeConnections(),
  ]);
  return {
    appUrl: ctx.env.APP_URL,
    programs: programs.map((program) => ({
      ...program,
      codesStuckOn: codeIssues.get(program.id)?.stuckOn ?? 0,
      codesStuckOff: codeIssues.get(program.id)?.stuckOff ?? 0,
      storeOffers: offers.filter((offer) => offer.programId === program.id),
    })),
    catalog,
    storeCatalog: store,
    stores,
    stripeConfigured: (await getStripe()).account !== null,
  };
});

/** Which stores the catalog import and the offer sync can reach. */
async function storeConnections() {
  const clients = await resolveStoreClients(getContext().db, getContext().env);
  return { apple: clients.apple !== null, google: clients.google !== null };
}

/** Imports the App Store and Google Play subscriptions (whichever are connected). */
export const importStoreCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  const ctx = getContext();
  return importStoreCatalog(ctx.db, await resolveStoreClients(ctx.db, ctx.env), user.id);
});

/** Retries a program's store offers (failed ones are made again, live ones are kept). */
export const syncStoreOffersFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    return { queued: await enqueueStoreOfferSync(ctx.db, ctx.jobs, data.id) };
  });

export const createProgramFn = createServerFn({ method: "POST" })
  .validator(programInputSchema)
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const programId = await createProgram(ctx.db, (await getStripe()).account, data, user.id);
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    await enqueueStoreOfferSync(ctx.db, ctx.jobs, programId);
    return programId;
  });

export const updateProgramFn = createServerFn({ method: "POST" })
  .validator(
    programInputSchema
      .omit({ slug: true })
      .extend({ ...id.shape, discount: programInputSchema.shape.discount.optional() }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const { id: programId, ...input } = data;
    await updateProgram(ctx.db, programId, input, user.id);
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    await enqueueStoreOfferSync(ctx.db, ctx.jobs, programId);
  });

/** The App Store listing sync's dependencies for the current request. */
function storeInfoDeps() {
  return { db: getContext().db, fetch: globalThis.fetch, now: () => new Date() };
}

export const archiveProgramFn = createServerFn({ method: "POST" })
  .validator(id.extend({ archived: z.boolean() }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const { changed } = await setProgramArchived(
      ctx.db,
      (await getStripe()).account,
      data.id,
      data.archived,
      user.id,
    );
    if (changed && data.archived) await queueProgramEndedEmails(ctx.db, ctx.jobs, data.id);
    if (changed) await enqueueStoreOfferSync(ctx.db, ctx.jobs, data.id);
    await enqueueNetworkSync(ctx.db, ctx.jobs);
  });

// --- Ledger and payouts -------------------------------------------------------------------------

export const getEntries = createServerFn({ method: "GET" })
  .validator(
    z.object({
      state: z.enum(["pending", "approved", "paid", "void"]).optional(),
      limit: z.coerce.number().int().min(1).max(1000).default(200),
    }),
  )
  .handler(async ({ data }) => {
    await requireStaff();
    const rows = await listEntries(getContext().db, { state: data.state, limit: data.limit + 1 });
    return { entries: rows.slice(0, data.limit), hasMore: rows.length > data.limit };
  });

export const voidEntryFn = createServerFn({ method: "POST" })
  .validator(id.extend({ reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    await voidEntry(getContext().db, data.id, data.reason, user.id);
  });

/** Owner only: makes a pending earning payable now (recorded in the audit log). */
export const approveEntryNowFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const ctx = getContext();
    const { partnerId } = await approveEntryNow(ctx.db, data.id, user.id);
    await ctx.jobs.send(QUEUES.notification, { type: "commissions_approved", partnerId, count: 1 });
  });

/** What the admin menu needs: which optional pages to show and what waits for action. */
export const getAdminNav = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const { db, env } = getContext();
  const [activePartners, pendingPartners, networkApplications, network, preview, unpaid] =
    await Promise.all([
      countActivePartners(db),
      countPendingPartners(db),
      countPendingNetworkApplications(db),
      networkInUse(db, env),
      payoutPreview(db),
      countUnpaidPayouts(db),
    ]);
  const status = await getAdminOnboardingStatus(db, env);
  return {
    // "Integrations" opens the provider the owner actually uses.
    integrationsHome: status.stripeDone
      ? ("/admin/stripe" as const)
      : status.revenueCatDone
        ? ("/admin/revenuecat" as const)
        : status.appleDone
          ? ("/admin/apple" as const)
          : status.googlePlayDone
            ? ("/admin/google-play" as const)
            : ("/admin/stripe" as const),
    showNetwork: network || networkApplications > 0,
    activePartners,
    pendingPartners,
    networkApplications,
    // Partners ready for a new batch, plus batch payouts not yet marked paid.
    payoutsToAct: preview.ready.length + unpaid,
  };
});

export const getPayouts = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const [batches, payable, preview, providers] = await Promise.all([
    listPayoutBatches(ctx.db),
    payableSummary(ctx.db),
    payoutPreview(ctx.db),
    getPayoutProvidersView(ctx.db, ctx.env, ctx.env.APP_URL),
  ]);
  const userIds = [
    ...batches.flatMap((batch) => batch.payouts.flatMap((p) => (p.userId ? [p.userId] : []))),
    ...preview.ready.flatMap((row) => (row.userId ? [row.userId] : [])),
  ];
  const detailsByUser = await payeeDetailsByUser(
    ctx.db,
    [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET],
    userIds,
  );
  const detailsFor = (userId: string | null) =>
    userId ? (detailsByUser.get(userId)?.details ?? null) : null;
  const hasStructuredFor = (userId: string | null) =>
    userId ? Boolean(detailsByUser.get(userId)?.structured) : false;
  // What the owner sends when the partner is paid in another currency (Alipay: CNY).
  const display = await readDisplayCurrency(ctx.db, { refresh: false });
  const estimateFor = (userId: string | null, amount: number, currency: string) => {
    const payee = userId ? detailsByUser.get(userId) : undefined;
    const to = payee ? payeeCurrency(payee) : null;
    if (!to || to === currency.toLowerCase()) return null;
    const converted = convertMinorUnits(amount, currency, to, display.rates);
    return converted === null ? null : { amount: converted, currency: to };
  };
  return {
    viewerRole: viewer.role,
    providers,
    batches: batches.map((batch) => ({
      ...batch,
      payouts: batch.payouts.map(({ userId, ...payout }) => ({
        ...payout,
        estimate: estimateFor(userId, payout.amount, payout.currency),
        payoutDetails: detailsFor(userId),
        hasStructured: hasStructuredFor(userId),
      })),
    })),
    payable,
    preview: {
      ...preview,
      ready: preview.ready.map(({ userId, ...row }) => ({
        ...row,
        estimate: estimateFor(userId, row.amount, row.currency),
        payoutDetails: detailsFor(userId),
      })),
      missingMethod: preview.missingMethod.map(({ userId: _u, ...row }) => row),
      belowMinimum: preview.belowMinimum.map(({ userId: _u, ...row }) => row),
    },
  };
});

export const createPayoutBatchFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  const ctx = getContext();
  const now = new Date();
  const batchId = await createPayoutBatch(ctx.db, { actorUserId: user.id, now });
  await queueMissingMethodEmails(ctx.db, ctx.jobs, now);
  return batchId;
});

/** Owner only: a payout for one partner now, even below the minimum payout ("pay anyway"). */
export const payPartnerNowFn = createServerFn({ method: "POST" })
  .validator(z.object({ partnerId: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const ctx = getContext();
    return createPayoutBatch(ctx.db, {
      actorUserId: user.id,
      now: new Date(),
      onlyPartnerId: data.partnerId,
    });
  });

/** Sends payout-method reminder emails to partners with approved balances missing a method. */
export const remindMissingPayoutMethodsFn = createServerFn({ method: "POST" })
  .validator(z.object({ partnerId: z.string().min(1).max(64).optional() }).optional())
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    const count = await queueMissingMethodEmails(ctx.db, ctx.jobs, new Date(), {
      partnerId: data?.partnerId,
      manual: true,
    });
    return { count };
  });

/** One transfer reference for every pending payout of a batch. */
export const markBatchPaidFn = createServerFn({ method: "POST" })
  .validator(id.extend({ reference: z.string().trim().max(200).nullable() }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const paid = await markBatchPaid(ctx.db, data.id, {
      reference: data.reference || null,
      actorUserId: user.id,
      now: new Date(),
    });
    if (paid.length > 0) await ctx.jobs.send(QUEUES.webhookDelivery, {});
    for (const payoutId of paid) {
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "payout_paid", payoutId },
        { singletonKey: `paid:${payoutId}` },
      );
    }
    return { paid: paid.length };
  });

export const markPayoutPaidFn = createServerFn({ method: "POST" })
  .validator(id.extend({ reference: z.string().trim().max(200).nullable() }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const newlyPaid = await markPayoutPaid(ctx.db, data.id, {
      reference: data.reference || null,
      actorUserId: user.id,
      now: new Date(),
    });
    // Deliver the payout.confirmed notification now rather than at the next scheduled run,
    // and tell the partner.
    if (newlyPaid) {
      await ctx.jobs.send(QUEUES.webhookDelivery, {});
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "payout_paid", payoutId: data.id },
        { singletonKey: `paid:${data.id}` },
      );
    }
  });

export const markPayoutFailedFn = createServerFn({ method: "POST" })
  .validator(id.extend({ error: z.string().trim().min(1).max(1000) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    await markPayoutFailed(ctx.db, data.id, {
      error: data.error,
      actorUserId: user.id,
      now: new Date(),
    });
    await ctx.jobs.send(
      QUEUES.notification,
      { type: "payout_failed", payoutId: data.id },
      { singletonKey: `payout-failed:${data.id}` },
    );
  });

// --- Payout Providers (Owner-only configuration & API execution) --------------------------------

export const savePayPalProviderFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      enabled: z.boolean(),
      mode: z.enum(["sandbox", "live"]),
      clientId: z.string().trim().max(256).nullable().optional(),
      clientSecret: z.string().trim().max(256).nullable().optional(),
      webhookId: z.string().trim().max(128).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await savePayPalConfig(ctx.db, ctx.env, { ...data, actorUserId: owner.id });
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const saveWiseProviderFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      enabled: z.boolean(),
      mode: z.enum(["sandbox", "live"]),
      apiToken: z.string().trim().max(512).nullable().optional(),
      profileId: z.string().trim().max(64).nullable().optional(),
      sourceCurrency: z.string().trim().max(8).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await saveWiseConfig(ctx.db, ctx.env, { ...data, actorUserId: owner.id });
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const generateWiseScaKeyFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  return generateAndSaveWiseScaKey(ctx.db, ctx.env, owner.id);
});

export const disconnectPayoutProviderFn = createServerFn({ method: "POST" })
  .validator(z.object({ provider: z.enum(["paypal", "wise"]) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await disconnectPayoutProvider(ctx.db, ctx.env, data.provider, owner.id);
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const testPayoutProviderFn = createServerFn({ method: "POST" })
  .validator(z.object({ provider: z.enum(["paypal", "wise"]) }))
  .handler(async ({ data }) => {
    await requireOwner();
    const ctx = getContext();
    return testPayoutProviderConnection({ db: ctx.db, env: ctx.env }, data.provider);
  });

/** Owner-only: submits eligible pending payouts in a batch through PayPal or Wise API. */
export const executeBatchPayoutsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      batchId: z.string().min(1).max(64),
      provider: z.enum(["paypal", "wise"]),
      payoutIds: z.array(z.string().min(1).max(64)).max(500).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    return executeBatchViaProvider(
      { db: ctx.db, env: ctx.env, jobs: ctx.jobs },
      {
        batchId: data.batchId,
        provider: data.provider,
        payoutIds: data.payoutIds,
        actorUserId: owner.id,
      },
    );
  });

/** Reconciles one submitted payout (or all submitted payouts) against PayPal / Wise. */
export const syncPayoutStatusFn = createServerFn({ method: "POST" })
  .validator(z.object({ payoutId: z.string().min(1).max(64).optional() }))
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    return syncSubmittedPayouts(
      { db: ctx.db, env: ctx.env, jobs: ctx.jobs },
      { payoutId: data.payoutId },
    );
  });

// --- Stripe -------------------------------------------------------------------------------------

export const getStripeSetup = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const { account, credentials } = await getStripe(ctx);
  // The first visit runs the read-only check, so the page never asks for what it can find out.
  if (account) {
    const [before] = await ctx.db
      .select({ checkedAt: settings.stripePermissionsCheckedAt })
      .from(settings);
    if (!before?.checkedAt) {
      await checkStripe(ctx.db, account).catch((error: unknown) => {
        console.warn("[stripe] first permission check failed", error);
      });
    }
  }
  const [config] = await ctx.db.select().from(settings);
  const [events, catalog, platforms] = await Promise.all([
    listStripeEvents(ctx.db, 50),
    listCatalog(ctx.db),
    readBillingPlatforms(ctx.db, "stripe"),
  ]);
  return {
    connection: stripeConnectionView(ctx.env.APP_URL, credentials, viewer.role === "owner"),
    appUrl: ctx.env.APP_URL,
    businessName: config?.businessName ?? "",
    webhookUrl: stripeWebhookUrl(ctx.env.APP_URL),
    requiredEvents: HANDLED_STRIPE_EVENTS,
    apiKeyConfigured: credentials.apiKey !== null,
    webhookSecretConfigured: credentials.webhookSecret !== null,
    permissions: config?.stripePermissions ?? null,
    checkedAt: config?.stripePermissionsCheckedAt ?? null,
    events,
    catalog,
    platforms,
  };
});

/** What the install page needs: the snippet's origin, a test code and the last check. */
export const getInstallFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const [[config], programRows, app, apple, googlePlay] = await Promise.all([
    ctx.db.select().from(settings),
    listPrograms(ctx.db),
    getAppLinkSettings(ctx.db),
    // Only to suggest the app's identifiers; a store connection that cannot be read is skipped.
    readAppleIapConfig(ctx.db, ctx.env).catch(() => null),
    readGooglePlayConfig(ctx.db, ctx.env).catch(() => null),
  ]);
  return {
    appUrl: ctx.env.APP_URL,
    trackingDomain: ctx.env.TRACKING_DOMAIN ?? null,
    appLinks: {
      settings: app,
      suggested: {
        iosBundleId: apple?.bundleId ?? null,
        androidPackageName: googlePlay?.packageName ?? null,
      },
      trackingDomain: ctx.env.TRACKING_DOMAIN ?? null,
      appUrl: ctx.env.APP_URL,
      canEdit: viewer.role === "owner",
      appStore: await getAppStoreListing(ctx.db),
    },
    checkCode: installCheckCode(ctx.env.AUTH_SECRET),
    verifiedAt: config?.installVerifiedAt ?? null,
    verifiedOrigin: config?.installVerifiedOrigin ?? null,
    attributionVerifiedAt: config?.attributionVerifiedAt ?? null,
    landingUrl: programRows.find((program) => program.status === "active")?.destinationUrl ?? null,
    legacyParams: config?.legacyReferralParams ?? [],
    outboundDomains: config?.outboundDomains ?? [],
    links: {
      legacyParams: config?.legacyReferralParams ?? [],
      outboundDomains: config?.outboundDomains ?? [],
      shortLinkTemplate: config?.shortLinkTemplate ?? null,
      shortLinkVerifiedAt: config?.shortLinkVerifiedAt ?? null,
      websiteUrl: config?.websiteUrl ?? null,
      canEdit: viewer.role === "owner",
    },
  };
});

// --- Referral links: legacy parameters and the custom short link ----------------------------

const appLinkField = z.string().trim().max(300).nullable();

export const saveAppLinksFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      iosTeamId: appLinkField,
      iosBundleId: appLinkField,
      appStoreId: appLinkField,
      androidPackageName: appLinkField,
      androidCertFingerprints: z.array(z.string().trim().max(200)).max(20),
      appUrlScheme: appLinkField,
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const saved = await saveAppLinkSettings(getContext().db, {
      values: data,
      actorUserId: owner.id,
    });
    // A store that cannot be read never fails the save: the listing records why.
    await syncAppStoreListing(storeInfoDeps()).catch((error: unknown) => {
      console.warn("[store-info] sync failed", error);
    });
    return saved;
  });

/** Reads the app's App Store listing again (the "Refresh" button). */
export const refreshStoreInfoFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const { listing, error } = await syncAppStoreListing(storeInfoDeps());
  return { listed: Boolean(listing), error: error?.code ?? null };
});

export const addLegacyParamsFn = createServerFn({ method: "POST" })
  .validator(z.object({ params: z.array(z.string().trim().max(32)).min(1).max(5) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    return addLegacyParams(getContext().db, { params: data.params, actorUserId: owner.id });
  });

export const saveOutboundDomainsFn = createServerFn({ method: "POST" })
  .validator(z.object({ domains: z.array(z.string().trim().max(253)).max(20) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    return saveOutboundDomains(getContext().db, { domains: data.domains, actorUserId: owner.id });
  });

export const saveShortLinkTemplateFn = createServerFn({ method: "POST" })
  .validator(z.object({ template: z.string().trim().max(300).nullable() }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    await saveShortLinkTemplate(getContext().db, {
      template: data.template,
      actorUserId: owner.id,
    });
    return { ok: true } as const;
  });

export const checkShortLinkFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  return checkShortLink(getContext().db, { fetch: globalThis.fetch, now: new Date() });
});

export const checkStripeFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  const { account } = await getStripe(ctx);
  if (!account) throw new ServiceError("stripe_not_configured", "No Stripe key is set");
  const report = await checkStripe(ctx.db, account);
  await enqueueNetworkSync(ctx.db, ctx.jobs);
  return report;
});

export const importCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  const ctx = getContext();
  const { account } = await getStripe(ctx);
  if (!account) throw new ServiceError("stripe_not_configured", "No Stripe key is set");
  return importCatalog(ctx.db, account, user.id);
});

/** Connects Stripe from the setup page: validate, store encrypted, create the webhook. */
export const saveStripeKeyFn = createServerFn({ method: "POST" })
  .validator(z.object({ apiKey: z.string().trim().min(1).max(300) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    const webhookUrl = stripeWebhookUrl(ctx.env.APP_URL);
    try {
      const account = createStripeAccount(createStripeClient(data.apiKey), webhookUrl);
      const outcome = await saveStripeApiKey(
        {
          db: ctx.db,
          env: ctx.env,
          webhookUrl,
          accountFor: () => account,
        },
        { apiKey: data.apiKey, actorUserId: owner.id },
      );
      // Best-effort initial catalog import so product filters & onboarding count are ready immediately.
      await importCatalog(ctx.db, account, owner.id).catch(() => {});
      await enqueueNetworkSync(ctx.db, ctx.jobs);
      return outcome;
    } finally {
      invalidateStripe();
    }
  });

export const saveStripeWebhookSecretFn = createServerFn({ method: "POST" })
  .validator(z.object({ secret: z.string().trim().min(1).max(300) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    try {
      await saveStripeWebhookSecret(
        { db: ctx.db, env: ctx.env },
        { secret: data.secret, actorUserId: owner.id },
      );
      await enqueueNetworkSync(ctx.db, ctx.jobs);
    } finally {
      invalidateStripe();
    }
    return { ok: true } as const;
  });

export const retryStripeEventFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    await getContext().jobs.send(QUEUES.stripeEvent, { eventId: data.id });
  });

// --- Outbound webhooks --------------------------------------------------------------------------

export const getWebhooks = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  return { ...(await listWebhooks(getContext().db)), eventTypes: OUTBOUND_EVENT_TYPES };
});

export const createWebhookEndpointFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      url: z
        .url()
        .refine(
          (url) => isPublicHttpsUrl(url),
          "Must be a public HTTPS URL (localhost and private addresses are not allowed)",
        ),
      description: z.string().trim().max(200).nullable(),
      eventTypes: z.array(z.enum(["payout.confirmed"])),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const db = getContext().db;
    const endpointId = createId("whe");
    await db.insert(webhookEndpoints).values({
      id: endpointId,
      url: data.url,
      description: data.description,
      eventTypes: data.eventTypes,
    });
    await recordAudit(db, {
      type: "webhook_endpoint.created",
      actorUserId: user.id,
      subjectType: "webhook_endpoint",
      subjectId: endpointId,
    });
    return endpointId;
  });

export const setWebhookEndpointEnabledFn = createServerFn({ method: "POST" })
  .validator(id.extend({ enabled: z.boolean() }))
  .handler(async ({ data }) => {
    await requireOwner();
    await getContext()
      .db.update(webhookEndpoints)
      .set({ enabled: data.enabled })
      .where(eq(webhookEndpoints.id, data.id));
  });

/** The signing secret is derived, not stored; it is shown to the owner on request. */
export const revealWebhookSecretFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireOwner();
    return endpointSecret(getContext().env.AUTH_SECRET, data.id);
  });

/** Sends one signed test `payout.confirmed` event immediately to verify the endpoint. */
export const sendTestWebhookFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.testWebhook, owner.id);
    if (!limit.allowed) {
      throw new ServiceError("rate_limited", "Too many test deliveries; try again soon", 429);
    }
    return sendTestWebhook(ctx.db, {
      endpointId: data.id,
      authSecret: ctx.env.AUTH_SECRET,
      fetch: globalThis.fetch,
      now: new Date(),
    });
  });

// --- Settings and team --------------------------------------------------------------------------

export const getSettingsFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  return { ...(await getSettings(getContext().db)), viewerRole: viewer.role };
});

export const updateSettingsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      businessName: upsertProductSchema.shape.name,
      websiteUrl: upsertProductSchema.shape.websiteUrl,
      logoUrl: z
        .url()
        .max(2048)
        .refine(
          (value) => value.startsWith("https://") || value.startsWith("http://"),
          "must be http(s)",
        )
        .nullable(),
      about: upsertProductSchema.shape.about,
      partnerTerms: z.string().trim().max(20_000).nullable(),
      autoApprovePartners: z.boolean(),
      /** Left out, it stays as it is (the setup wizard does not ask). */
      requirePartnerProof: z.boolean().optional(),
      payoutMinimums: z.record(z.string().regex(/^[a-z]{3}$/), z.number().int().min(0)),
      payoutDay: z.number().int().min(1).max(28).nullable(),
      /** Left out, it stays as it is. */
      displayCurrency: z.enum(DISPLAY_CURRENCIES).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const ctx = getContext();
    if (
      data.logoUrl &&
      !data.logoUrl.startsWith("https://") &&
      !isOwnBrandLogoUrl(data.logoUrl, ctx.env.APP_URL)
    ) {
      throw new ServiceError("invalid_logo_url", "Logo URL must use https://", 400);
    }
    await ctx.db.update(settings).set(data);
    if (!data.logoUrl || !isOwnBrandLogoUrl(data.logoUrl, ctx.env.APP_URL)) {
      await ctx.db.delete(brandLogos).where(eq(brandLogos.id, 1));
    }
    // The first rates come now rather than with the next daily run.
    if (data.displayCurrency) await readDisplayCurrency(ctx.db);
    await recordAudit(ctx.db, { type: "settings.updated", actorUserId: user.id });
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const addAdminFn = createServerFn({ method: "POST" })
  .validator(z.object({ email: z.email() }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const db = getContext().db;
    const email = data.email.toLowerCase();
    // Pre-creating the user means their first magic-link sign-in lands on an admin account.
    await db
      .insert(users)
      .values({ id: createId("usr"), email, role: "admin" })
      .onConflictDoUpdate({ target: users.email, set: { role: "admin" } });
    await recordAudit(db, { type: "team.admin_added", actorUserId: owner.id, data: { email } });
  });

export const removeAdminFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const db = getContext().db;
    await db
      .update(users)
      .set({ role: "partner" })
      .where(and(eq(users.id, data.id), eq(users.role, "admin")));
    await recordAudit(db, {
      type: "team.admin_removed",
      actorUserId: owner.id,
      subjectType: "user",
      subjectId: data.id,
    });
  });

// --- Apple App Store (iOS StoreKit 2) -----------------------------------------------------------

export const getAppleIapSetupFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const [config, platforms, events] = await Promise.all([
    getAppleIapPublicView(ctx.db, ctx.env, ctx.env.APP_URL),
    readBillingPlatforms(ctx.db, "apple_iap"),
    listBillingProviderEvents(ctx.db, "apple_iap", 50),
  ]);
  return {
    config: { ...config, platforms },
    events,
    canEdit: viewer.role === "owner",
  };
});

export const saveAppleIapConfigFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      enabled: z.boolean(),
      mode: z.enum(["sandbox", "live"]),
      bundleId: z.string().trim().max(255).nullable().optional(),
      keyId: z.string().trim().max(64).nullable().optional(),
      issuerId: z.string().trim().max(128).nullable().optional(),
      privateKeyPem: z.string().trim().max(8192).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await saveAppleIapConfig(ctx.db, ctx.env, { ...data, actorUserId: owner.id });
    const cfg = await readAppleIapConfig(ctx.db, ctx.env);
    let notifications: AppleNotificationCheck | null = null;
    if (cfg.key && cfg.bundleId && cfg.enabled) {
      // Best effort, like Stripe's: the catalog is ready when the owner sets up a program, and
      // the owner hears if Apple keeps no notification history (read only: their URLs stay).
      await importStoreCatalog(ctx.db, await resolveStoreClients(ctx.db, ctx.env), owner.id).catch(
        () => null,
      );
      notifications = await checkAppleNotificationUrls(ctx.db, ctx.env, ctx.env.APP_URL).catch(
        () => null,
      );
    }
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true as const, notifications };
  });

/** Apps the App Store Connect API key can see, to pick the bundle id. */
export const listAppleAppsFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return listAppleApps(ctx.db, ctx.env);
});

export const disconnectAppleIapFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  await disconnectAppleIapConfig(ctx.db, ctx.env, owner.id);
  await enqueueNetworkSync(ctx.db, ctx.jobs);
  return { ok: true } as const;
});

export const testAppleIapConnectionFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return testAppleIapConnection(ctx.db, ctx.env);
});

export const syncAppleIapHistoryFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return syncAppleNotificationHistory({
    db: ctx.db,
    env: ctx.env,
    jobs: ctx.jobs,
  });
});

// --- Google Play Billing (Android) --------------------------------------------------------------

export const getGooglePlaySetupFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const canEdit = viewer.role === "owner";
  const [config, platforms, events] = await Promise.all([
    getGooglePlayPublicView(ctx.db, ctx.env, ctx.env.APP_URL, canEdit),
    readBillingPlatforms(ctx.db, "google_play"),
    listBillingProviderEvents(ctx.db, "google_play", 50),
  ]);
  return {
    config: { ...config, platforms },
    events,
    canEdit,
  };
});

export const saveGooglePlayConfigFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      enabled: z.boolean(),
      mode: z.enum(["sandbox", "live"]),
      packageName: z.string().trim().max(255).nullable().optional(),
      serviceAccountJson: z.string().trim().max(16_384).nullable().optional(),
      webhookToken: z.string().trim().max(256).nullable().optional(),
      rotateWebhookToken: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await saveGooglePlayConfig(ctx.db, ctx.env, { ...data, actorUserId: owner.id });
    // Best effort: the base plans are ready when the owner sets up a program.
    if (data.enabled) {
      await importStoreCatalog(ctx.db, await resolveStoreClients(ctx.db, ctx.env), owner.id).catch(
        () => null,
      );
    }
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const disconnectGooglePlayFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  await disconnectGooglePlayConfig(ctx.db, ctx.env, owner.id);
  await enqueueNetworkSync(ctx.db, ctx.jobs);
  return { ok: true } as const;
});

export const testGooglePlayConnectionFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return testGooglePlayConnection(ctx.db, ctx.env);
});

export const syncGooglePlayFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return syncGooglePlayReconciliation({
    db: ctx.db,
    env: ctx.env,
    jobs: ctx.jobs,
  });
});

// --- RevenueCat (iOS + Android) -----------------------------------------------------------------

export const getRevenueCatSetupFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const canEdit = viewer.role === "owner";
  const [config, platforms, events] = await Promise.all([
    getRevenueCatPublicView(ctx.db, ctx.env, ctx.env.APP_URL, canEdit),
    readBillingPlatforms(ctx.db, "revenuecat"),
    listBillingProviderEvents(ctx.db, "revenuecat", 50),
  ]);
  return {
    config: { ...config, platforms },
    events,
    canEdit,
  };
});

export const saveRevenueCatConfigFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      enabled: z.boolean(),
      mode: z.enum(["sandbox", "live"]),
      webhookSecret: z.string().trim().max(256).nullable().optional(),
      rotateWebhookSecret: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await saveRevenueCatConfig(ctx.db, ctx.env, { ...data, actorUserId: owner.id });
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const disconnectRevenueCatFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  await disconnectRevenueCatConfig(ctx.db, ctx.env, owner.id);
  await enqueueNetworkSync(ctx.db, ctx.jobs);
  return { ok: true } as const;
});

/** Platform selection is independent of credentials so environment-managed providers can use it. */
export const saveBillingPlatformsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      provider: z.enum(["stripe", "apple_iap", "google_play", "revenuecat"]),
      platforms: z
        .array(z.enum(["web", "ios", "android"]))
        .min(1)
        .max(3),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    const platforms = await saveBillingPlatforms(ctx.db, {
      provider: data.provider,
      platforms: data.platforms,
      actorUserId: owner.id,
    });
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return { ok: true as const, platforms };
  });
