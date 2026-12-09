import { HANDLED_STRIPE_EVENTS, isProgramOpen } from "@betterrewards/core";
import { createServerFn } from "@tanstack/react-start";
import { asc, desc, eq } from "drizzle-orm";
import { partnerShortLink } from "../../lib/links";
import { requireOwner, requireStaff, requireUser } from "../auth/session.server";
import { getAppleIapPublicView } from "../billing/providers/apple-iap/config";
import { getGooglePlayPublicView } from "../billing/providers/google-play/config";
import { readBillingPlatformsMap } from "../billing/platforms";
import { getRevenueCatPublicView } from "../billing/providers/revenuecat/config";
import { getContext, getStripe, stripeWebhookUrl } from "../context";
import { clicks, programs, settings } from "../db/schema/index";
import { partnerAgreement } from "../services/branding";
import { checkStripe } from "../services/catalog";
import { installCheckCode } from "../services/install";
import {
  oauthNetworkOrigin,
  partnerNetworkLinkAvailable,
  resolveNetworkConfig,
} from "../services/network";
import { stripeConnectionView } from "../billing/providers/stripe/setup";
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
import { getPayoutProvidersView } from "../payout-providers/config";
import { getAvailablePayeeMethods } from "../payout-providers/registry";
import { listPrograms } from "../services/programs";
import { listStoreProducts } from "../services/store-catalog";
import { listStoreOffers } from "../services/store-offers";
import { listCatalog, partnersForUser, portalOverview } from "../services/queries";

// --- Product (Owner) onboarding -----------------------------------------------------------------

export const getAdminOnboardingStatusFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  if (viewer.role !== "owner") {
    return {
      needsOnboarding: false,
      brandDone: true,
      stripeDone: true,
      appleDone: false,
      googlePlayDone: false,
      revenueCatDone: false,
      billingDone: true,
      programDone: true,
      installDone: true,
      attributionDone: true,
      mobileEventsDone: true,
      payoutsDone: true,
      requiredComplete: true,
      launchReady: true,
      completedAt: null,
    };
  }
  const ctx = getContext();
  return getAdminOnboardingStatus(ctx.db, ctx.env);
});

export const getAdminOnboardingFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  const { account, credentials } = await getStripe(ctx);
  if (account) {
    const [before] = await ctx.db
      .select({ checkedAt: settings.stripePermissionsCheckedAt })
      .from(settings);
    if (!before?.checkedAt) {
      await checkStripe(ctx.db, account).catch((error: unknown) => {
        console.warn("[stripe] onboarding permission check failed", error);
      });
    }
  }
  const [
    status,
    [config],
    programRows,
    catalog,
    net,
    payoutProviders,
    appleIap,
    googlePlay,
    revenueCat,
    platforms,
    storeCatalog,
    storeOffers,
  ] = await Promise.all([
    getAdminOnboardingStatus(ctx.db, ctx.env),
    ctx.db.select().from(settings),
    listPrograms(ctx.db),
    listCatalog(ctx.db),
    resolveNetworkConfig(ctx.db, ctx.env),
    getPayoutProvidersView(ctx.db, ctx.env, ctx.env.APP_URL),
    getAppleIapPublicView(ctx.db, ctx.env, ctx.env.APP_URL),
    getGooglePlayPublicView(ctx.db, ctx.env, ctx.env.APP_URL, true),
    getRevenueCatPublicView(ctx.db, ctx.env, ctx.env.APP_URL, true),
    readBillingPlatformsMap(ctx.db),
    listStoreProducts(ctx.db),
    listStoreOffers(ctx.db),
  ]);
  const activePrograms = programRows.filter((program) => program.status === "active");
  const payoutsDone = API_PAYOUT_PROVIDERS.some((provider) => payoutProviders[provider].enabled);
  return {
    status: { ...status, payoutsDone },
    payoutProviders,
    appleIap: { ...appleIap, platforms: platforms.apple_iap },
    googlePlay: { ...googlePlay, platforms: platforms.google_play },
    revenueCat: { ...revenueCat, platforms: platforms.revenuecat },
    appUrl: ctx.env.APP_URL,
    settings: config ?? null,
    stripe: {
      webhookUrl: stripeWebhookUrl(ctx.env.APP_URL),
      requiredEvents: HANDLED_STRIPE_EVENTS,
      connection: stripeConnectionView(ctx.env.APP_URL, credentials, true),
      apiKeyConfigured: credentials.apiKey !== null,
      webhookSecretConfigured: credentials.webhookSecret !== null,
      permissions: config?.stripePermissions ?? null,
      checkedAt: config?.stripePermissionsCheckedAt ?? null,
      catalogCount: catalog.length,
      catalog,
      platforms: platforms.stripe,
    },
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
      eligibleStripeProductIds: program.eligibleStripeProductIds,
      storeProducts: program.storeProducts,
      stripeCouponId: program.stripeCouponId,
      couponDuration: program.couponDuration,
      couponDurationMonths: program.couponDurationMonths,
      endsAt: program.endsAt,
    })),
    storeCatalog,
    storeOffers,
    stores: {
      apple: appleIap.hasPrivateKey && Boolean(appleIap.bundleId),
      google: googlePlay.configured,
    },
    install: {
      appUrl: ctx.env.APP_URL,
      checkCode: installCheckCode(ctx.env.AUTH_SECRET),
      verifiedAt: config?.installVerifiedAt ?? null,
      verifiedOrigin: config?.installVerifiedOrigin ?? null,
      attributionVerifiedAt: config?.attributionVerifiedAt ?? null,
      legacyParams: config?.legacyReferralParams ?? [],
      outboundDomains: config?.outboundDomains ?? [],
      landingUrl: activePrograms[0]?.destinationUrl ?? config?.websiteUrl ?? null,
    },
    links: {
      legacyParams: config?.legacyReferralParams ?? [],
      outboundDomains: config?.outboundDomains ?? [],
      shortLinkTemplate: config?.shortLinkTemplate ?? null,
      shortLinkVerifiedAt: config?.shortLinkVerifiedAt ?? null,
      websiteUrl: config?.websiteUrl ?? null,
      canEdit: true,
    },
    // Always offer optional one-click connection to app.betterrewards.network until connected;
    // there is no custom network URL or separate env toggle.
    network: !net ? { networkUrl: oauthNetworkOrigin(ctx.env) } : null,
  };
});

export const completeAdminOnboardingFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  await completeAdminOnboarding(getContext().db, owner.id);
  return { ok: true } as const;
});

// --- Partner onboarding -------------------------------------------------------------------------

export const getPartnerOnboardingStatusFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireUser();
  if (viewer.role !== "partner") {
    return {
      needsOnboarding: false,
      reviewRequired: false,
      requireProof: false,
      profileDone: true,
      programDone: true,
      payoutDone: true,
      requiredComplete: true,
      hasApprovedProgram: false,
      hasOpenPrograms: false,
      hasOtherOpenPrograms: false,
      completedAt: null,
    };
  }
  const ctx = getContext();
  const secrets = [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET];
  return getPartnerOnboardingStatus(ctx.db, secrets, viewer.id);
});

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
    net,
  ] = await Promise.all([
    getPartnerOnboardingStatus(ctx.db, secrets, user.id, now),
    getPartnerProfile(ctx.db, user.id),
    partnersForUser(ctx.db, user.id),
    getPayeeDetails(ctx.db, secrets, user.id),
    getAvailablePayeeMethods(ctx.db, ctx.env),
    ctx.db.select().from(settings),
    partnerAgreement(ctx.db),
    ctx.db.select().from(programs).orderBy(asc(programs.createdAt)),
    resolveNetworkConfig(ctx.db, ctx.env),
  ]);
  const openPrograms = allPrograms
    .filter((program) => isProgramOpen({ status: program.status, endsAt: program.endsAt }, now))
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
      .select({ createdAt: clicks.createdAt })
      .from(clicks)
      .where(eq(clicks.partnerId, primary.partner.id))
      .orderBy(desc(clicks.createdAt))
      .limit(1);
    share = {
      programId: primary.program.id,
      programName: primary.program.name,
      via: code ? destination.toString() : null,
      short: code
        ? partnerShortLink(
            {
              template: config?.shortLinkTemplate ?? null,
              trackingDomain: ctx.env.TRACKING_DOMAIN,
            },
            code,
          )
        : null,
      promoCode: activePromo,
      promoNotes: primary.program.promoNotes,
      holdDays: primary.program.holdDays,
      lastClickAt: lastClick?.createdAt ?? null,
    };
  }

  const isLinked = memberships.some((row) => row.partner.networkProfileId);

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
        rateType: row.program.rateType,
        rateBps: row.program.rateBps,
        rateAmount: row.program.rateAmount,
        rateCurrency: row.program.rateCurrency,
        durationKind: row.program.durationKind,
        durationMonths: row.program.durationMonths,
        holdDays: row.program.holdDays,
        attributionWindowDays: row.program.attributionWindowDays,
        discountBps: row.program.discountBps,
      },
    })),
    payee,
    availablePayeeMethods,
    share,
    canLinkNetwork: !isLinked && (await partnerNetworkLinkAvailable(ctx.db, net)),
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
