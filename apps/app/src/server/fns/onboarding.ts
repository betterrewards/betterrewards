import { createServerFn } from "@tanstack/react-start";
import { asc, desc, eq } from "drizzle-orm";
import { readyBillingProvidersFor } from "../../lib/billing-providers";
import { partnerShortLink } from "../../lib/links";
import { currentAccount, requireOwner, requireUser } from "../auth/session.server";
import { promotionCodeIssuer, readBillingViews, storeConnections } from "../billing/connectors";
import { getContext } from "../context";
import { clickDaily, programs, settings } from "../db/schema/index";
import { partnerAgreement } from "../services/branding";
import { liveTrackingDomain } from "../services/tracking-domain";
import { installCheckCode } from "../services/install";
import {
  announceReadyApplications,
  completeAdminOnboarding,
  completePartnerOnboarding,
  getAdminOnboardingStatus,
  getPartnerOnboardingStatus,
  getPartnerProfile,
  partnerProfileInputSchema,
  savePartnerProfile,
} from "../services/onboarding";
import { getPayeeDetails } from "../services/payees";
import { API_PAYOUT_PROVIDERS } from "../../lib/payout-channels";
import { getAvailablePayeeMethods, getPayoutProvidersView } from "../payout-providers/registry";
import { listPrograms } from "../services/programs";
import { listStoreProducts } from "../services/store-catalog";
import { listStoreOffers } from "../services/store-offers";
import { listWebCatalog, partnersForUser, portalOverview } from "../services/queries";
import { isProgramDiscoverable } from "../services/program-lifecycle";
import { effectiveProgramColumns, effectiveTerms } from "../services/terms";

// --- Product (Owner) onboarding -----------------------------------------------------------------

export const getAdminOnboardingFn = createServerFn({ method: "GET" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  const deps = { db: ctx.db, env: ctx.env, jobs: ctx.jobs, appUrl: ctx.env.APP_URL, canEdit: true };
  // The billing views first: Stripe's runs its first permission check, which the status reads.
  const billing = await readBillingViews(deps);
  const [
    status,
    [config],
    programRows,
    payoutProviders,
    webCatalog,
    storeCatalog,
    storeOffers,
    stores,
    issuer,
  ] = await Promise.all([
    getAdminOnboardingStatus(ctx.db, ctx.env),
    ctx.db.select().from(settings),
    listPrograms(ctx.db),
    getPayoutProvidersView(deps),
    listWebCatalog(ctx.db),
    listStoreProducts(ctx.db),
    listStoreOffers(ctx.db),
    storeConnections(ctx.db, ctx.env),
    promotionCodeIssuer(ctx),
  ]);
  const activePrograms = programRows.filter((program) => program.status === "active");
  const payoutsDone = API_PAYOUT_PROVIDERS.some((provider) => payoutProviders[provider].enabled);
  return {
    status: { ...status, payoutsDone },
    payoutProviders,
    /** Every billing provider's setup view, keyed by provider. */
    billing,
    appUrl: ctx.env.APP_URL,
    settings: config ?? null,
    ownerEmail: owner.email,
    activePrograms: activePrograms.map((program) => ({
      id: program.id,
      slug: program.slug,
      name: program.name,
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
      discountBps: program.discountBps,
      description: program.description,
      promoNotes: program.promoNotes,
      webProductIds: program.webProductIds,
      storeProducts: program.storeProducts,
      couponId: program.couponId,
      couponDuration: program.couponDuration,
      couponDurationMonths: program.couponDurationMonths,
      endsAt: program.endsAt,
    })),
    /** Every web provider's imported products, for the program's product picker. */
    webCatalog,
    /** A connected provider can create the program's coupon and partner codes. */
    promotionCodesAvailable: issuer !== null,
    storeCatalog,
    storeOffers,
    stores,
    install: {
      appUrl: ctx.env.APP_URL,
      checkCode: installCheckCode(ctx.env.AUTH_SECRET),
      verifiedAt: config?.installVerifiedAt ?? null,
      verifiedOrigin: config?.installVerifiedOrigin ?? null,
      attributionVerifiedAt: config?.attributionVerifiedAt ?? null,
      legacyParams: config?.legacyReferralParams ?? [],
      outboundDomains: config?.outboundDomains ?? [],
      landingUrl: activePrograms[0]?.destinationUrl ?? config?.websiteUrl ?? null,
      webProviders: readyBillingProvidersFor(status.billingProviders, "web"),
    },
    links: {
      legacyParams: config?.legacyReferralParams ?? [],
      outboundDomains: config?.outboundDomains ?? [],
      shortLinkTemplate: config?.shortLinkTemplate ?? null,
      shortLinkVerifiedAt: config?.shortLinkVerifiedAt ?? null,
      websiteUrl: config?.websiteUrl ?? null,
      canEdit: true,
    },
  };
});

export const completeAdminOnboardingFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  await completeAdminOnboarding(getContext().db, owner.id);
  return { ok: true } as const;
});

// --- Partner onboarding -------------------------------------------------------------------------

export const getPartnerOnboardingFn = createServerFn({ method: "GET" }).handler(async () => {
  const user = await requireUser();
  const ctx = getContext();
  const secrets = [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET];
  const now = new Date();
  const [
    status,
    profile,
    memberships,
    payee,
    availablePayeeMethods,
    [config],
    agreement,
    allPrograms,
  ] = await Promise.all([
    currentAccount().then((account) =>
      getPartnerOnboardingStatus(ctx.db, secrets, user.id, now, account ?? undefined),
    ),
    getPartnerProfile(ctx.db, user.id),
    partnersForUser(ctx.db, user.id),
    getPayeeDetails(ctx.db, secrets, user.id),
    getAvailablePayeeMethods(ctx.db, ctx.env),
    ctx.db.select().from(settings),
    partnerAgreement(ctx.db),
    ctx.db.select().from(programs).orderBy(asc(programs.createdAt)),
  ]);
  const openPrograms = allPrograms
    .filter((program) => isProgramDiscoverable(program, now))
    .map((program) => ({
      id: program.id,
      slug: program.slug,
      name: program.name,
      description: program.description,
      rateType: program.rateType,
      rateBps: program.rateBps,
      rateAmount: program.rateAmount,
      rateCurrency: program.rateCurrency,
      durationKind: program.durationKind,
      durationMonths: program.durationMonths,
      holdDays: program.holdDays,
      attributionWindowDays: program.attributionWindowDays,
      attributionModel: program.attributionModel,
      discountBps: program.discountBps,
      promoNotes: program.promoNotes,
      destinationUrl: program.destinationUrl,
    }));

  const activeMemberships = memberships.filter(
    (row) => !row.partner.leftAt && row.partner.status !== "rejected",
  );
  // Joined programs show the terms in force; the open ones above keep the program's own.
  const effectiveByPartner = await effectiveTerms(
    ctx.db,
    activeMemberships.map((row) => row.partner.id),
  );
  const primary =
    activeMemberships.find((row) => row.partner.status === "approved") ?? activeMemberships[0];

  let share: {
    programId: string;
    programName: string;
    via: string | null;
    short: string | null;
    promoCode: string | null;
    promoNotes: string | null;
    holdDays: number;
    lastClickAt: Date | null;
  } | null = null;

  if (primary && primary.partner.status === "approved") {
    const overview = await portalOverview(ctx.db, primary.partner.id, now);
    const code = overview.codes[0] ?? null;
    const destination = new URL(primary.program.destinationUrl);
    if (code) destination.searchParams.set("via", code);
    const activePromo = overview.promotionCodes.find((promo) => promo.active)?.code ?? null;
    const [lastClick] = await ctx.db
      .select({ at: clickDaily.lastClickAt })
      .from(clickDaily)
      .where(eq(clickDaily.partnerId, primary.partner.id))
      .orderBy(desc(clickDaily.day))
      .limit(1);
    share = {
      programId: primary.program.id,
      programName: primary.program.name,
      via: code ? destination.toString() : null,
      short: code
        ? partnerShortLink(
            {
              template: config?.shortLinkTemplate ?? null,
              trackingDomain: liveTrackingDomain(ctx.env, config),
            },
            code,
          )
        : null,
      promoCode: activePromo,
      promoNotes: primary.program.promoNotes,
      holdDays: effectiveByPartner.get(primary.partner.id)?.holdDays ?? primary.program.holdDays,
      lastClickAt: lastClick?.at ?? null,
    };
  }

  return {
    status,
    user: {
      id: user.id,
      email: user.email,
      // Prefill with the name given on the join page's application.
      name: user.name || (activeMemberships.find((row) => row.partner.name)?.partner.name ?? ""),
    },
    company: {
      name: config?.businessName ?? "",
      about: config?.about ?? null,
      websiteUrl: config?.websiteUrl ?? null,
      logoUrl: config?.logoUrl ?? null,
      payoutDay: config?.payoutDay ?? null,
      payoutMinimums: config?.payoutMinimums ?? {},
    },
    profile,
    // What the partner wrote on the join page's application, so the wizard does not ask twice.
    applicationNote:
      activeMemberships.find((row) => row.partner.applicationNote?.trim())?.partner
        .applicationNote ?? null,
    terms: agreement?.text ?? null,
    openPrograms,
    memberships: activeMemberships.map((row) => ({
      partnerId: row.partner.id,
      status: row.partner.status,
      program: {
        id: row.program.id,
        slug: row.program.slug,
        name: row.program.name,
        ...effectiveProgramColumns(row.program, effectiveByPartner.get(row.partner.id)),
        attributionWindowDays: row.program.attributionWindowDays,
        discountBps: row.program.discountBps,
      },
    })),
    payee,
    availablePayeeMethods,
    share,
  };
});

export const savePartnerProfileFn = createServerFn({ method: "POST" })
  .validator(partnerProfileInputSchema)
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    await savePartnerProfile(ctx.db, user.id, data);
    // The owner hears about an application only once it has what they need to decide.
    await announceReadyApplications(ctx.db, ctx.jobs, user.id);
    return { ok: true } as const;
  });

export const completePartnerOnboardingFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireUser();
  const ctx = getContext();
  await completePartnerOnboarding(
    ctx.db,
    [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET],
    user.id,
  );
  return { ok: true } as const;
});
