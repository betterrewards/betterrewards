import { createServerFn } from "@tanstack/react-start";
import { isProgramOpen, nextPayoutDate } from "@betterrewards/core";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { readLocale } from "../../i18n/locale.server";
import { partnerShortLink, partnerViaLink } from "../../lib/links";
import { shortLinkApps } from "../services/app-links";
import { payableByCurrency, upcomingPayout } from "../services/payout-timeline";
import { liveTrackingDomain } from "../services/tracking-domain";
import { balances } from "../services/ledger";
import { currentUser, HttpError, requireUser } from "../auth/session.server";
import { promotionCodeIssuer, sellingPlatforms } from "../billing/connectors";
import { getContext } from "../context";
import { oidcLabel } from "../env";
import { programs, settings } from "../db/schema/index";
import { deleteAccount, leaveProgram, renamePartner } from "../services/account";
import { partnerAgreement } from "../services/branding";
import { ANALYTICS_RANGES, type AnalyticsDays, analyticsReport } from "../services/analytics";
import { customCodeSchema, isCodeAvailable } from "../services/codes";
import { notFound } from "@tanstack/react-router";
import { ServiceError } from "../services/errors";
import { portalChecklist } from "../services/insights";
import { deliverWebhooksSoon } from "../services/change-events";
import {
  announceReadyApplications,
  getPartnerProfile,
  isBillingReady,
  isPartnerReviewRequired,
  partnerProfileInputSchema,
  savePartnerProfile,
} from "../services/onboarding";
import { applyToProgram } from "../services/partners";
import {
  getPayeeDetails,
  payeeInputSchema,
  queuePayeeChangedEmail,
  savePayeeDetails,
} from "../services/payees";
import { getAvailablePayeeMethods } from "../payout-providers/registry";
import { readPublicInstanceCapabilities } from "../services/public-pages";
import { pickDefaultEstimatePrice, readPublicPriceContext } from "../services/typical-price";
import {
  listEntries,
  partnerForUserInProgram,
  partnersForUser,
  portalOverview,
} from "../services/queries";
import { QUEUES } from "../queue";
import { secondFactorStatus } from "../services/second-factor";
import { estimateInCurrency, payeeCurrency } from "../services/exchange-rates";
import { liveDiscountProgramIds, shownDiscountBps } from "../services/discount-live";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { isProgramDiscoverable } from "../services/program-lifecycle";
import { listOfferedMaterials } from "../services/materials";
import { listProductImages } from "../services/product-images";
import { effectiveProgramColumns, effectiveTerms } from "../services/terms";

// Partner portal and the public join page.

/** The portal for one of the account's programs (`program`), defaulting to the first. */
export const getPortal = createServerFn({ method: "GET" })
  .validator(
    z.object({
      program: z.string().max(64).optional(),
      /** Only the links page shows the materials; the other pages do not read them. */
      materials: z.boolean().default(false),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    const memberships = await partnersForUser(ctx.db, user.id);
    if (memberships.length === 0) throw new HttpError(404, "No partner profile for this account");
    const membership = memberships.find((row) => row.program.id === data.program) ?? memberships[0];
    if (!membership) throw new HttpError(404, "No partner profile for this account");
    const { program } = membership;
    // A partner never learns their group exists, nor their number (it tells how many partners
    // there are): neither is sent to the portal.
    const { groupId: _groupId, number: _number, ...partner } = membership.partner;
    const effective = (await effectiveTerms(ctx.db, [partner.id])).get(partner.id);
    const now = new Date();
    // A partner not yet approved (or turned down) sees the program and their checklist only.
    const earning = partner.status === "approved" || partner.status === "suspended";
    const [
      [payee, availablePayeeMethods],
      billingReady,
      liveDiscounts,
      platforms,
      config,
      [overview, entries],
    ] = await Promise.all([
      Promise.all([
        getPayeeDetails(ctx.db, [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET], user.id),
        getAvailablePayeeMethods(ctx.db, ctx.env),
      ]),
      // Pre-launch: applications are welcome before billing is connected, but no commission can
      // be recorded until it is — the portal says so instead of letting partners share in vain.
      isBillingReady(ctx.db),
      liveDiscountProgramIds(ctx.db, [program]),
      sellingPlatforms(ctx.db, ctx.env),
      earning
        ? ctx.db
            .select({
              payoutDay: settings.payoutDay,
              shortLinkTemplate: settings.shortLinkTemplate,
              trackingDomain: settings.trackingDomain,
              trackingDomainVerifiedAt: settings.trackingDomainVerifiedAt,
              appStoreId: settings.appStoreId,
              androidPackageName: settings.androidPackageName,
            })
            .from(settings)
            .then(([row]) => row)
        : undefined,
      earning
        ? Promise.all([
            portalOverview(ctx.db, partner.id, now),
            listEntries(ctx.db, { partnerId: partner.id, limit: 100, forPartner: true }),
          ])
        : [null, []],
    ]);
    const checklist = await portalChecklist(ctx.db, {
      partnerIds: memberships.map((row) => row.partner.id),
      approved: memberships.some((row) => row.partner.status === "approved"),
      hasPayee: payee !== null,
      programId: program.id,
    });
    const switcher = memberships.map((row) => ({
      programId: row.program.id,
      name: row.program.name,
      status: row.partner.status,
    }));
    const programOpen = isProgramOpen({ status: program.status, endsAt: program.endsAt }, now);
    if (!earning || !overview) {
      return {
        partner,
        memberships: switcher,
        payee,
        availablePayeeMethods,
        checklist,
        programOpen,
        billingReady,
        platforms,
        program: {
          id: program.id,
          slug: program.slug,
          name: program.name,
          ...effectiveProgramColumns(program, effective),
          attributionWindowDays: program.attributionWindowDays,
          discountBps: shownDiscountBps(program, liveDiscounts),
          destinationUrl: program.destinationUrl,
        },
        nextPayoutOn: null,
        upcoming: null,
        payoutEstimate: null,
        trackingDomain: null,
        overview: null,
        entries: [],
        links: null,
        // Materials load only for earning members (below); everyone else gets none.
        materials: [],
      };
    }
    const upcoming = await upcomingPayout(ctx.db, {
      partnerId: partner.id,
      payoutDay: config?.payoutDay ?? null,
      payoutMinimums: overview.payoutMinimums,
      payable: payableByCurrency(overview.balances, overview.payouts),
    });
    // Paid in another currency (Alipay pays CNY): roughly what the balance comes to there.
    const payoutCurrency = payee ? payeeCurrency(payee) : null;
    const balanceTotal = overview.balances[0];
    const payoutEstimate = balanceTotal
      ? await estimateInCurrency(
          ctx.db,
          balanceTotal.approved + balanceTotal.pending,
          balanceTotal.currency,
          payoutCurrency,
        )
      : null;
    const code = overview.codes[0] ?? null;
    // Earning members who have not left the program see its materials (the image
    // route re-checks the same membership on every request).
    const materials =
      data.materials && !partner.leftAt
        ? await listOfferedMaterials(ctx.db, program.id, program.destinationUrl)
        : [];
    return {
      partner,
      memberships: switcher,
      payee,
      availablePayeeMethods,
      checklist,
      programOpen,
      billingReady,
      platforms,
      program: {
        id: program.id,
        name: program.name,
        ...effectiveProgramColumns(program, effective),
        attributionWindowDays: program.attributionWindowDays,
        discountBps: shownDiscountBps(program, liveDiscounts),
        destinationUrl: program.destinationUrl,
        promoNotes: program.promoNotes,
      },
      nextPayoutOn: config?.payoutDay ? nextPayoutDate(config.payoutDay, now) : null,
      upcoming,
      payoutEstimate,
      trackingDomain: liveTrackingDomain(ctx.env, config),
      overview,
      entries,
      materials,
      // A closed program's links no longer work, so they are not offered.
      links:
        code && programOpen
          ? {
              via: partnerViaLink(program.destinationUrl, code),
              short: partnerShortLink(
                {
                  template: config?.shortLinkTemplate ?? null,
                  trackingDomain: liveTrackingDomain(ctx.env, config),
                },
                code,
              ),
              /** The phones the short link takes to the app or its store. */
              shortApps: shortLinkApps({
                appLinks: program.appLinks,
                trackingDomain: liveTrackingDomain(ctx.env, config),
                app: config,
              }),
            }
          : null,
    };
  });

/** The account's numbers for a time range, across its programs or for one of them. */
export const getPortalAnalytics = createServerFn({ method: "GET" })
  .validator(
    z.object({
      days: z.coerce
        .number()
        .refine((value): value is AnalyticsDays => ANALYTICS_RANGES.some((days) => days === value))
        .default(30),
      program: z.string().max(64).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    const memberships = await partnersForUser(ctx.db, user.id);
    if (memberships.length === 0) throw new HttpError(404, "No partner profile for this account");
    const scoped = data.program
      ? memberships.filter((row) => row.program.id === data.program)
      : memberships;
    const report = await analyticsReport(ctx.db, {
      days: data.days,
      now: new Date(),
      partnerIds: scoped.map((row) => row.partner.id),
    });
    return {
      report,
      programs: memberships.map((row) => ({ id: row.program.id, name: row.program.name })),
    };
  });

/**
 * Programs an approved partner can also join, with their status in each. Someone without an
 * approved membership only sees their own: programs are found through a join link until then.
 */
export const getPortalPrograms = createServerFn({ method: "GET" }).handler(async () => {
  const user = await requireUser();
  const ctx = getContext();
  const memberships = await partnersForUser(ctx.db, user.id);
  if (memberships.length === 0) throw new HttpError(404, "No partner profile for this account");
  const canBrowse = memberships.some(
    (row) => row.partner.status === "approved" || row.partner.status === "rejected",
  );
  const now = new Date();
  const rows = canBrowse
    ? await ctx.db.select().from(programs).orderBy(asc(programs.createdAt))
    : memberships.map((row) => row.program);
  const statusByProgram = new Map(memberships.map((row) => [row.program.id, row.partner.status]));
  const partnerByProgram = new Map(memberships.map((row) => [row.program.id, row.partner.id]));
  // Joined programs show the terms in force; open ones the program's own.
  const effectiveByPartner = await effectiveTerms(
    ctx.db,
    memberships.map((row) => row.partner.id),
  );
  const agreement = await partnerAgreement(ctx.db);
  const liveDiscounts = await liveDiscountProgramIds(ctx.db, rows);
  return {
    terms: agreement?.text ?? null,
    defaultName: memberships[0]?.partner.name ?? user.name,
    // A directory of other programs, when the instance names one (PORTAL_DISCOVER_URL).
    discoverUrl: ctx.env.PORTAL_DISCOVER_URL ?? null,
    programs: rows
      .filter((program) => statusByProgram.has(program.id) || isProgramDiscoverable(program, now))
      .map((program) => ({
        id: program.id,
        slug: program.slug,
        name: program.name,
        description: program.description,
        ...effectiveProgramColumns(
          program,
          effectiveByPartner.get(partnerByProgram.get(program.id) ?? ""),
        ),
        discountBps: shownDiscountBps(program, liveDiscounts),
        endsAt: program.endsAt,
        open: isProgramOpen({ status: program.status, endsAt: program.endsAt }, now),
        status: statusByProgram.get(program.id) ?? null,
      })),
  };
});

/** Live availability for the code field on the apply forms. */
export const checkCodeFn = createServerFn({ method: "GET" })
  .validator(z.object({ code: z.string().max(64) }))
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    const parsed = customCodeSchema.safeParse(data.code);
    if (!parsed.success) return { valid: false, available: false };
    const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.codeCheck, user.id);
    if (!limit.allowed)
      throw new ServiceError("rate_limited", "Too many checks; try again soon", 429);
    return {
      valid: true,
      available: await isCodeAvailable(
        ctx.db,
        await promotionCodeIssuer(getContext()),
        parsed.data,
      ),
    };
  });

/** How the partner wants to be paid (one setting for all their programs). */
export const savePayeeFn = createServerFn({ method: "POST" })
  .validator(payeeInputSchema)
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    if (user.role !== "partner" && (await partnersForUser(ctx.db, user.id)).length === 0) {
      throw new HttpError(403, "Partners only");
    }
    const allowedMethods = await getAvailablePayeeMethods(ctx.db, ctx.env);
    const { destinationChanged } = await savePayeeDetails(
      ctx.db,
      ctx.env.AUTH_SECRET,
      user.id,
      data,
      { allowedMethods, previousAuthSecret: ctx.env.PREVIOUS_AUTH_SECRET },
    );
    if (destinationChanged) await queuePayeeChangedEmail(ctx.jobs, user.id);
    return { ok: true } as const;
  });

/** Public program info for the join page; no partner or revenue data. */
export const getJoinPage = createServerFn({ method: "GET" })
  .validator(z.object({ slug: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const ctx = getContext();
    const [program] = await ctx.db
      .select({
        id: programs.id,
        name: programs.name,
        slug: programs.slug,
        rateType: programs.rateType,
        rateBps: programs.rateBps,
        rateAmount: programs.rateAmount,
        rateCurrency: programs.rateCurrency,
        durationKind: programs.durationKind,
        durationMonths: programs.durationMonths,
        holdDays: programs.holdDays,
        attributionWindowDays: programs.attributionWindowDays,
        attributionModel: programs.attributionModel,
        destinationUrl: programs.destinationUrl,
        discountBps: programs.discountBps,
        couponId: programs.couponId,
        appStoreOfferId: programs.appStoreOfferId,
        googlePlayOfferId: programs.googlePlayOfferId,
        description: programs.description,
        status: programs.status,
        endsAt: programs.endsAt,
        listed: programs.listed,
      })
      .from(programs)
      .where(eq(programs.slug, data.slug));
    if (
      !program ||
      !isProgramOpen({ status: program.status, endsAt: program.endsAt }, new Date())
    ) {
      // The router's not-found: the not-found page with HTTP 404, not an error page.
      throw notFound();
    }
    const user = await currentUser();
    const existing = user ? await partnerForUserInProgram(ctx.db, user.id, program.id) : null;
    const [[config], agreement, capabilities, priceContext, liveDiscounts, images] =
      await Promise.all([
        ctx.db.select().from(settings),
        partnerAgreement(ctx.db),
        readPublicInstanceCapabilities(ctx.db, ctx.env),
        readPublicPriceContext(ctx.db),
        liveDiscountProgramIds(ctx.db, [program]),
        listProductImages(ctx.db, ctx.env.APP_URL),
      ]);
    const defaultEstimatePrice = pickDefaultEstimatePrice(
      priceContext.prices,
      priceContext.eligibleByProgram.get(program.id) ?? [],
    );
    const {
      couponId: _coupon,
      appStoreOfferId: _apple,
      googlePlayOfferId: _play,
      ...shown
    } = program;
    return {
      // A discount nothing can give yet is not promised (see discount-live).
      program: { ...shown, discountBps: shownDiscountBps(program, liveDiscounts) },
      viewer: user ? { email: user.email, name: user.name, role: user.role } : null,
      // Someone who left can apply again.
      partnerStatus: existing && !existing.partner.leftAt ? existing.partner.status : null,
      rejectionReason: existing?.partner.statusReason ?? null,
      company: {
        name: config?.businessName ?? "",
        tagline: config?.tagline ?? null,
        about: config?.about ?? null,
        audiences: config?.audiences ?? [],
        websiteUrl: config?.websiteUrl ?? null,
        logoUrl: config?.logoUrl ?? null,
      },
      images,
      payoutMinimums: config?.payoutMinimums ?? {},
      payoutDay: config?.payoutDay ?? null,
      autoApprove: capabilities.autoApprove,
      payoutMethods: capabilities.payoutMethods,
      automatedPayouts: capabilities.automatedPayouts,
      platforms: capabilities.platforms,
      defaultEstimatePrice,
      googleEnabled: Boolean(ctx.env.GOOGLE_CLIENT_ID && ctx.env.GOOGLE_CLIENT_SECRET),
      /** The OIDC provider's name, when it is the only way to sign in. */
      onlyOidc: ctx.env.OIDC_ONLY ? oidcLabel(ctx.env) : null,
      terms: agreement?.text ?? null,
      /** Where approved partners go, when it is not this app's own portal. */
      portalHost: ctx.env.PARTNER_PORTAL_URL ? new URL(ctx.env.PARTNER_PORTAL_URL).host : null,
    };
  });

export const applyFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      programSlug: z.string().min(1).max(64),
      name: z.string().trim().min(1).max(120),
      note: z.string().trim().max(1000).nullable(),
      customCode: customCodeSchema.nullable().optional(),
      acceptedTerms: z.boolean().optional(),
      /** The one-form application also collects the partner profile, saved before applying. */
      profile: partnerProfileInputSchema.optional(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.partnerApply, user.id);
    if (!limit.allowed) {
      throw new ServiceError("rate_limited", "Too many applications; try again soon", 429);
    }
    if (data.profile) await savePartnerProfile(ctx.db, user.id, data.profile);
    const partner = await applyToProgram(ctx.db, await promotionCodeIssuer(getContext()), {
      userId: user.id,
      email: user.email,
      program: { slug: data.programSlug },
      name: data.name,
      note: data.note || null,
      customCode: data.customCode ?? null,
      acceptedTerms: data.acceptedTerms ?? false,
      locale: readLocale(),
    });
    // Auto-approved partners get their welcome email. Staff hear about a pending application
    // once the profile it needs is complete (now, or when the partner saves it).
    if (partner.status === "approved") {
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "partner_approved", partnerId: partner.id },
        { singletonKey: `applied:${partner.id}:${partner.statusChangedAt?.getTime() ?? 0}` },
      );
    } else {
      await announceReadyApplications(ctx.db, ctx.jobs, user.id);
    }
    await deliverWebhooksSoon(ctx.db, ctx.jobs);
    return { status: partner.status };
  });

/** Public branded affiliate directory for the root `/` landing page (no auth required). */
export const getPublicDirectoryFn = createServerFn({ method: "GET" }).handler(async () => {
  const ctx = getContext();
  const now = new Date();
  const [[config], rows, capabilities, priceContext] = await Promise.all([
    ctx.db.select().from(settings),
    ctx.db.select().from(programs).orderBy(asc(programs.createdAt)),
    readPublicInstanceCapabilities(ctx.db, ctx.env),
    readPublicPriceContext(ctx.db),
  ]);
  const liveDiscounts = await liveDiscountProgramIds(ctx.db, rows);
  const openPrograms = rows
    .filter((program) => isProgramDiscoverable(program, now))
    .map((program) => ({
      id: program.id,
      slug: program.slug,
      name: program.name,
      description: program.description,
      destinationUrl: program.destinationUrl,
      rateType: program.rateType,
      rateBps: program.rateBps,
      rateAmount: program.rateAmount,
      rateCurrency: program.rateCurrency,
      durationKind: program.durationKind,
      durationMonths: program.durationMonths,
      holdDays: program.holdDays,
      attributionWindowDays: program.attributionWindowDays,
      attributionModel: program.attributionModel,
      discountBps: shownDiscountBps(program, liveDiscounts),
      endsAt: program.endsAt,
      defaultEstimatePrice: pickDefaultEstimatePrice(
        priceContext.prices,
        priceContext.eligibleByProgram.get(program.id) ?? [],
      ),
    }));
  return {
    company: {
      name: config?.businessName ?? "",
      tagline: config?.tagline ?? null,
      about: config?.about ?? null,
      websiteUrl: config?.websiteUrl ?? null,
      logoUrl: config?.logoUrl ?? null,
    },
    payoutDay: config?.payoutDay ?? null,
    payoutMinimums: config?.payoutMinimums ?? {},
    autoApprove: capabilities.autoApprove,
    payoutMethods: capabilities.payoutMethods,
    automatedPayouts: capabilities.automatedPayouts,
    platforms: capabilities.platforms,
    programs: openPrograms,
  };
});

/** For an account in no program yet: what it can apply to (invite-only programs by link). */
export const getOpenProgramsFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireUser();
  const ctx = getContext();
  const now = new Date();
  const rows = await ctx.db.select().from(programs).orderBy(asc(programs.createdAt));
  return rows
    .filter((program) => isProgramDiscoverable(program, now))
    .map((program) => ({
      id: program.id,
      slug: program.slug,
      name: program.name,
      description: program.description,
    }));
});

// --- The partner's own account ------------------------------------------------------------------

export const getAccountFn = createServerFn({ method: "GET" }).handler(async () => {
  const user = await requireUser();
  const ctx = getContext();
  const [memberships, twoStep, profile, reviewRequired, payee, availablePayeeMethods] =
    await Promise.all([
      partnersForUser(ctx.db, user.id),
      secondFactorStatus(ctx.db, user.id),
      getPartnerProfile(ctx.db, user.id),
      isPartnerReviewRequired(ctx.db),
      getPayeeDetails(ctx.db, [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET], user.id),
      getAvailablePayeeMethods(ctx.db, ctx.env),
    ]);
  // Money pending or payable in any program makes a missing payout method urgent.
  const owed =
    memberships.length > 0 &&
    (await Promise.all(memberships.map((row) => balances(ctx.db, row.partner.id)))).some((rows) =>
      rows.some((row) => row.pending > 0 || row.approved > 0),
    );
  return {
    email: user.email,
    twoStep,
    name: memberships[0]?.partner.name ?? user.name,
    role: user.role,
    profile,
    reviewRequired,
    payee,
    availablePayeeMethods,
    owed,
    memberships: memberships.map((row) => ({
      programId: row.program.id,
      programName: row.program.name,
      status: row.partner.status,
      leftAt: row.partner.leftAt,
    })),
  };
});

export const renameFn = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(1).max(120) }))
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    await renamePartner(ctx.db, user.id, data.name);
    await deliverWebhooksSoon(ctx.db, ctx.jobs);
  });

export const leaveProgramFn = createServerFn({ method: "POST" })
  .validator(z.object({ programId: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    await leaveProgram(ctx.db, await promotionCodeIssuer(getContext()), user.id, data.programId);
    await deliverWebhooksSoon(ctx.db, ctx.jobs);
  });

export const deleteAccountFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireUser();
  const ctx = getContext();
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.accountDelete, user.id);
  if (!limit.allowed) {
    throw new ServiceError("rate_limited", "Too many requests; try again later", 429);
  }
  await deleteAccount(ctx.db, await promotionCodeIssuer(getContext()), user.id);
  await deliverWebhooksSoon(ctx.db, ctx.jobs);
  return { ok: true } as const;
});
