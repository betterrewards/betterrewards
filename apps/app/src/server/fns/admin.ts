import {
  convertMinorUnits,
  createId,
  DISPLAY_CURRENCIES,
  type ImportSourceData,
} from "@betterrewards/core";
import { payoutProviderSchema, productProfileSchema } from "../../lib/provider-ids";
import { createServerFn } from "@tanstack/react-start";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { readyBillingProvidersFor } from "../../lib/billing-providers";
import {
  ANALYTICS_RANGES,
  type AnalyticsDays,
  analyticsPrograms,
  analyticsReport,
} from "../services/analytics";
import { adminHome } from "../services/admin-home";
import { listAuditEvents, listConversions } from "../services/insights";
import {
  promotionCodeIssuer,
  readBillingConnections,
  resolveStoreApis,
  storeAppIdentifiers,
  storeConnections,
} from "../billing/connectors";
import { resolveProviderEnv } from "../provider-env";
import { billingProviderInfo } from "../../lib/billing-providers";
import { appLinkSettingsOf, saveAppLinkSettings } from "../services/app-links";
import { syncAppStoreListing } from "../services/store-info";
import { partnerApproval } from "../../lib/partner-approval";
import { readSettings } from "../services/settings";
import { requireConfirmedOwner, requireOwner, requireStaff } from "../auth/session.server";
import { getContext } from "../context";
import {
  addLegacyParams,
  checkShortLink,
  getLinkSettings,
  missingLegacyParams,
  saveOutboundDomains,
  saveShortLinkTemplate,
  withLegacyParams,
} from "../services/link-settings";
import { brandLogos, settings, users, webhookEndpoints } from "../db/schema/index";
import { API_SCOPES, apiScopeSchema } from "../api/scopes";
import { createApiToken, listApiTokens, revokeApiToken } from "../api/tokens";
import { QUEUES } from "../queue";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import {
  approvedPartnerIds,
  programCodeIssues,
  queueProgramEndedEmails,
  setProgramArchived,
} from "../services/program-lifecycle";
import { recordAudit } from "../services/audit";
import { isOwnBrandLogoUrl } from "../services/branding";
import { payeeCurrency, readDisplayCurrency } from "../services/exchange-rates";
import { secondFactorStatus } from "../services/second-factor";
import { getPayeeDetails, payeeDetailsByUser, unpaidDestinationChanges } from "../services/payees";
import { searchPaletteForViewer } from "../services/palette-search";
import { getAdminOnboardingStatus, getPartnerProfile } from "../services/onboarding";
import { importStoreCatalog, listStoreProducts } from "../services/store-catalog";
import { enqueueStoreOfferSync, listStoreOffers } from "../services/store-offers";
import { installCheckCode } from "../services/install";
import {
  liveTrackingDomain,
  readLiveTrackingDomain,
  saveTrackingDomain,
  trackingDomainData,
  verifyTrackingDomain,
} from "../services/tracking-domain";
import { domainsBinding } from "../runtime";
import { invitePartners } from "../services/invites";
import {
  announceInstanceChange,
  announceProgramChange,
  deliverWebhooksSoon,
} from "../services/change-events";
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
  createPartnerGroup,
  deletePartnerGroup,
  listPartnerGroups,
  MAX_PARTNERS_PER_MOVE,
  movePartnersToGroup,
  updatePartnerGroup,
} from "../services/partner-groups";
import {
  enqueuePromotionCodeJobs,
  previewImport,
  runImport,
  type ImportInput,
} from "../services/import";
import {
  IMPORT_CUSTOMER_PROVIDERS,
  type ImportCustomerProvider,
  type ImportPlan,
} from "../services/import-plan";
import { readCustomersCsv, readPartnersCsv } from "../services/import-rows";
import {
  IMPORT_SOURCE_MAX_ROWS,
  IMPORT_SOURCES,
  readImportSource,
} from "../services/import-sources";
import { linkDiscountCodes } from "../services/discount-links";
import { DISCOUNT_LINKS_PER_REQUEST } from "../../lib/import-format";
import { MAX_LEGACY_PARAMS, parseShortLinkTemplate } from "../../lib/links";
import { androidReady, appleAppSiteAssociation, assetLinks, iosReady } from "../../lib/app-links";
import { APP_BILLING_PROVIDERS } from "../../lib/billing-providers";
import { programTermsFromRow } from "../services/terms";
import {
  createPayoutBatch,
  markBatchPaid,
  markPayoutFailed,
  markPayoutPaid,
  payoutPreview,
  queueMissingMethodEmails,
} from "../services/payouts";
import { getPayoutProvidersView } from "../payout-providers/registry";
import { executeBatchViaProvider, syncSubmittedPayouts } from "../payout-providers/service";
import {
  createMaterial,
  deleteMaterial,
  listMaterials,
  updateMaterial,
} from "../services/materials";
import {
  confirmRiskFlagBySuspendingPartner,
  countOpenRiskFlags,
  dismissRiskFlag,
  listOpenRiskFlagsForPartner,
  listRiskFlags,
  partnersWithOpenRiskFlags,
  RISK_PAGE_LIMIT,
} from "../services/risk";
import { MATERIAL_BODY_MAX, MATERIAL_TITLE_MAX, MATERIAL_URL_MAX } from "../../lib/materials";
import {
  createProgram,
  ensureProgramCoupon,
  listPrograms,
  programInputSchema,
  updateProgram,
} from "../services/programs";
import {
  getSettings,
  listWebCatalog,
  listEntries,
  listPartners,
  listPayoutBatches,
  listWebhooks,
  partnerDetail,
  payableSummary,
} from "../services/queries";
import {
  CHAT_OUTBOUND_EVENT_TYPES,
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  endpointSecret,
  OUTBOUND_EVENT_TYPES,
  sendTestWebhook,
  webhookEndpointInputSchema,
} from "../services/webhooks";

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
  return adminHome(db, env, new Date());
});

/** The ⌘K palette's staff search over this instance's partners and programs (at most 8 each). */
export const searchPaletteFn = createServerFn({ method: "GET" })
  .validator(z.object({ q: z.string().trim().max(120) }))
  .handler(async ({ data }) => {
    const viewer = await requireStaff();
    return searchPaletteForViewer(getContext().db, viewer, data.q);
  });

// --- Partners ----------------------------------------------------------------------------------

export const getPartners = createServerFn({ method: "GET" })
  .validator(
    z.object({
      status: z.enum(["pending", "approved", "rejected", "suspended"]).optional(),
      program: z.string().max(64).optional(),
      /** A group id, or "none" for partners in no group. */
      group: z.string().max(64).optional(),
      q: z.string().max(120).optional(),
    }),
  )
  .handler(async ({ data }) => {
    await requireStaff();
    const db = getContext().db;
    const [partners, programs, groups, openRiskHints] = await Promise.all([
      listPartners(db, {
        status: data.status,
        programId: data.program,
        groupId: data.group === "none" ? null : data.group,
        query: data.q,
      }),
      listPrograms(db),
      listPartnerGroups(db),
      countOpenRiskFlags(db),
    ]);
    return {
      partners,
      openRiskHints,
      programs: programs.map((p) => ({ id: p.id, name: p.name, status: p.status })),
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        programId: g.programId,
        programName: g.programName,
      })),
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
    const [{ shortLinkTemplate }, trackingDomain, openRiskFlags] = await Promise.all([
      getLinkSettings(ctx.db),
      readLiveTrackingDomain(ctx.db, ctx.env),
      // Staff only (this function is the partner page's): partners never see their hints.
      listOpenRiskFlagsForPartner(ctx.db, data.id),
    ]);
    return {
      ...detail,
      // What the page shows, not the account itself: the full details are in the payout files.
      payee: payee && {
        method: payee.method,
        details: payee.details,
        legalName: payee.legalName,
        taxId: payee.taxId,
      },
      profile,
      openRiskFlags,
      trackingDomain,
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
      await promotionCodeIssuer(getContext()),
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
    await deliverWebhooksSoon(ctx.db, ctx.jobs);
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
    await setPartnerStatus(
      ctx.db,
      await promotionCodeIssuer(getContext()),
      data.id,
      data.status,
      user.id,
      {
        reason: data.reason ?? null,
      },
    );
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
    await deliverWebhooksSoon(ctx.db, ctx.jobs);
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

// --- Partner groups -----------------------------------------------------------------------------

const groupTermsSchema = {
  rate: rateSchema.nullable(),
  duration: durationSchema.nullable(),
  holdDays: z.number().int().min(0).max(365).nullable(),
};

export const getPartnerGroupsFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const db = getContext().db;
  const [groups, programs, openRiskHints] = await Promise.all([
    listPartnerGroups(db),
    listPrograms(db),
    countOpenRiskFlags(db),
  ]);
  return {
    groups,
    openRiskHints,
    programs: programs.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      terms: programTermsFromRow(p, []),
    })),
  };
});

/** Who becomes a partner when they apply, and what they agree to. */
export const getApplicationRulesFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const { db } = getContext();
  const [config, openRiskHints] = await Promise.all([readSettings(db), countOpenRiskFlags(db)]);
  return {
    approval: partnerApproval(config),
    partnerTerms: config?.partnerTerms ?? null,
    openRiskHints,
    viewerRole: viewer.role,
  };
});

export const createPartnerGroupFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      programId: z.string().min(1).max(64),
      name: z.string().trim().min(1).max(80),
      ...groupTermsSchema,
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    return createPartnerGroup(getContext().db, data, user.id);
  });

export const updatePartnerGroupFn = createServerFn({ method: "POST" })
  .validator(
    id.extend({
      name: z.string().trim().min(1).max(80),
      ...groupTermsSchema,
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const { id: groupId, ...input } = data;
    await updatePartnerGroup(getContext().db, groupId, input, user.id);
  });

export const deletePartnerGroupFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const user = await requireStaff();
    await deletePartnerGroup(getContext().db, data.id, user.id);
  });

/** Moves partners into a group, or out of all groups with `groupId: null`. One transaction. */
export const movePartnersFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      partnerIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_PARTNERS_PER_MOVE),
      groupId: z.string().min(1).max(64).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    return movePartnersToGroup(getContext().db, data.partnerIds, data.groupId, user.id);
  });

// --- Risk hints ----------------------------------------------------------------------------------
// Reading and dismissing a hint needs the same role as approving partners (staff), and so does
// suspending one for a hint: exactly the roles of the partner actions they mirror.

export const getRiskFlagsFn = createServerFn({ method: "GET" })
  .validator(z.object({ view: z.enum(["open", "all"]).default("open") }))
  .handler(async ({ data }) => {
    await requireStaff();
    const db = getContext().db;
    const [flags, openRiskHints] = await Promise.all([
      listRiskFlags(db, { view: data.view }),
      countOpenRiskFlags(db),
    ]);
    return { flags, openRiskHints, more: flags.length === RISK_PAGE_LIMIT };
  });

export const dismissRiskFlagFn = createServerFn({ method: "POST" })
  .validator(id.extend({ note: z.string().trim().max(500).nullable().optional() }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    await dismissRiskFlag(getContext().db, data.id, user.id, data.note ?? null);
    return { ok: true } as const;
  });

/** Suspends the hint's partner (with its emails, audit and event) and confirms the hint. */
export const suspendPartnerForRiskFlagFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    await confirmRiskFlagBySuspendingPartner(
      ctx.db,
      await promotionCodeIssuer(ctx),
      data.id,
      user.id,
    );
    await deliverWebhooksSoon(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

/** Queues a risk check now (the sweep also runs on its schedule). */
export const queueRiskSweepFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  // Two at once do no harm: the second finds the first one's lock and returns.
  await ctx.jobs.send(QUEUES.riskSweep, {});
});

export const addReferralCodeFn = createServerFn({ method: "POST" })
  .validator(id.extend({ code: z.string().min(2).max(63) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    return addReferralCode(getContext().db, data.id, data.code, user.id);
  });

export const mapPromotionCodeFn = createServerFn({ method: "POST" })
  .validator(id.extend({ externalId: z.string().regex(/^promo_[A-Za-z0-9]+$/) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    await mapPromotionCode(
      ctx.db,
      await promotionCodeIssuer(getContext()),
      data.id,
      data.externalId,
      user.id,
    );
  });

export const createPromotionCodeFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    const result = await ensurePromotionCode(
      ctx.db,
      await promotionCodeIssuer(getContext()),
      data.id,
    );
    if (!result) {
      throw new ServiceError(
        "not_available",
        "The partner must be approved, the program must have a discount, and a payment provider that creates codes must be connected",
      );
    }
    return result;
  });

// --- Importing partners and customers ----------------------------------------------------------

// The service refuses more than 1 MB with a clear message; this only stops absurd bodies.
const importFileSchema = z.object({
  csvText: z.string().max(10_000_000),
  mapping: z.record(z.string().max(40), z.string().max(200).nullable()),
});

const customerProviderSchema = z.enum(IMPORT_CUSTOMER_PROVIDERS);

const importInputSchema = z.object({
  programId: z.string().min(1).max(64),
  source: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("csv"),
      partners: importFileSchema.nullable(),
      customers: importFileSchema.extend({ provider: customerProviderSchema }).nullable(),
    }),
    z.object({
      type: z.literal("platform"),
      platform: z.string().min(1).max(40),
      // Goes into a header: printable characters without spaces.
      apiKey: z
        .string()
        .trim()
        .regex(/^[\x21-\x7e]{1,300}$/),
      /** The payment provider of the platform's customers; null leaves them out. */
      provider: customerProviderSchema.nullable(),
    }),
  ]),
});

type ReadImport = Pick<ImportInput, "partners" | "customers" | "maxRows"> &
  Pick<ImportSourceData, "linkParams"> & { leftOut: ImportSourceData["leftOut"] | null };

/** Reads the uploaded files, or the platform, into the standard rows the import runs on. */
async function readImport({
  source,
}: Pick<z.infer<typeof importInputSchema>, "source">): Promise<ReadImport> {
  if (source.type === "csv") {
    return {
      partners: source.partners && readPartnersCsv(source.partners),
      customers: source.customers && {
        table: readCustomersCsv(source.customers),
        provider: source.customers.provider,
      },
      linkParams: [],
      leftOut: null,
    };
  }
  const { partners, customers, linkParams, leftOut } = await readImportSource(source.platform, {
    apiKey: source.apiKey,
    fetch: globalThis.fetch,
  });
  return {
    partners,
    customers: source.provider && { table: customers, provider: source.provider },
    maxRows: IMPORT_SOURCE_MAX_ROWS,
    linkParams,
    leftOut,
  };
}

/** Handled rows shown on the page; every problem goes along, for the page and its download. */
const IMPORT_SHOWN_ROWS = 10;

const importFileView = (
  file: NonNullable<ImportPlan["partners"] | ImportPlan["customers"]>,
  table: { headers: string[] } | null | undefined,
) => ({
  counts: file.counts,
  errors: file.errors,
  /** The headings of the skipped rows' cells, for the download. */
  headers: table?.headers ?? [],
  rows: file.rows
    .slice(0, IMPORT_SHOWN_ROWS)
    .map(({ line, label, action }) => ({ line, label, action: action.type })),
});

const importPlanView = (plan: ImportPlan, read: ReadImport) => ({
  partners: plan.partners && importFileView(plan.partners, read.partners),
  customers: plan.customers && importFileView(plan.customers, read.customers?.table),
  missingGroups: plan.missingGroups,
  leftOut: read.leftOut,
});

/** The customer-importable providers connected on this instance (saved and switched on). */
async function connectedCustomerProviders(
  ctx: ReturnType<typeof getContext>,
): Promise<ImportCustomerProvider[]> {
  const connections = await readBillingConnections(
    ctx.db,
    resolveProviderEnv(ctx.env.AUTH_SECRET, ctx.env),
  );
  return IMPORT_CUSTOMER_PROVIDERS.filter((provider) => connections[provider].connected);
}

export const getImportDataFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const [programRows, providers, promotions, openRiskHints] = await Promise.all([
    listPrograms(ctx.db),
    connectedCustomerProviders(ctx),
    promotionCodeIssuer(ctx),
    countOpenRiskFlags(ctx.db),
  ]);
  return {
    viewerRole: viewer.role,
    openRiskHints,
    programs: programRows.map((program) => ({
      id: program.id,
      name: program.name,
      status: program.status,
      /** What a group created by the import inherits. */
      terms: programTermsFromRow(program, []),
    })),
    /** Whether discount codes can be linked: a connected provider keeps them. */
    linksDiscountCodes: promotions !== null,
    customerProviders: providers.map((provider) => ({
      id: provider,
      label: billingProviderInfo(provider).label,
    })),
    /** Platforms the import can read from directly, besides CSV files. */
    platforms: IMPORT_SOURCES.map(({ id: platform, name, apiKey }) => ({
      id: platform,
      name,
      apiKey,
    })),
  };
});

/** The preview step: the server reads and plans everything; the browser's guesses are not trusted. */
export const previewImportFn = createServerFn({ method: "POST" })
  .validator(importInputSchema)
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const read = await readImport(data);
    const [plan, { legacyParams }] = await Promise.all([
      connectedCustomerProviders(ctx).then((connectedProviders) =>
        previewImport(ctx.db, { ...read, programId: data.programId, connectedProviders }),
      ),
      getLinkSettings(ctx.db),
    ]);
    return {
      ...importPlanView(plan, read),
      /** Parameters of the platform's links not accepted here yet; only the owner can add them. */
      legacyParams: user.role === "owner" ? missingLegacyParams(legacyParams, read.linkParams) : [],
    };
  });

export const runImportFn = createServerFn({ method: "POST" })
  .validator(
    importInputSchema.extend({
      /** Groups to create for the partners in them, as asked for by the preview. */
      newGroups: z
        .array(z.object({ name: z.string().trim().min(1).max(80), ...groupTermsSchema }))
        .max(200),
      sendApprovalEmails: z.boolean().default(false),
      legacyParams: z.array(z.string().trim().min(1).max(32)).max(MAX_LEGACY_PARAMS).default([]),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    if (data.legacyParams.length > 0) {
      // Adding a legacy link parameter is an owner setting (as on the install page).
      if (user.role !== "owner") {
        throw new ServiceError("owner_only", "Only the owner can add a legacy link parameter", 403);
      }
      // Refused before anything is imported, not after.
      withLegacyParams((await getLinkSettings(ctx.db)).legacyParams, data.legacyParams);
    }
    const read = await readImport(data);
    const result = await runImport(
      ctx.db,
      {
        jobs: ctx.jobs,
        promotions: await promotionCodeIssuer(ctx),
        actorUserId: user.id,
        sendApprovalEmails: data.sendApprovalEmails,
        newGroups: data.newGroups,
      },
      {
        ...read,
        programId: data.programId,
        connectedProviders: await connectedCustomerProviders(ctx),
      },
    );
    if (data.legacyParams.length > 0) {
      await addLegacyParams(ctx.db, { params: data.legacyParams, actorUserId: user.id });
    }
    if (result.changedPartnerIds.length > 0) await deliverWebhooksSoon(ctx.db, ctx.jobs);
    return { ...importPlanView(result, read), discountCodes: result.discountCodes };
  });

/** Links one portion of the discount codes an import brought to their partners. */
export const linkDiscountCodesFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      programId: z.string().min(1).max(64),
      links: z
        .array(
          z.object({
            partnerId: z.string().min(1).max(64),
            code: z.string().trim().min(1).max(128),
          }),
        )
        .max(DISCOUNT_LINKS_PER_REQUEST),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    return linkDiscountCodes(ctx.db, await promotionCodeIssuer(ctx), {
      ...data,
      actorUserId: user.id,
    });
  });

// --- Programs ----------------------------------------------------------------------------------

export const getPrograms = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  const [programs, catalog, codeIssues] = await Promise.all([
    listPrograms(ctx.db),
    listWebCatalog(ctx.db),
    programCodeIssues(ctx.db, new Date()),
  ]);
  const [store, offers, stores] = await Promise.all([
    listStoreProducts(ctx.db),
    listStoreOffers(ctx.db),
    storeConnections(ctx.db, ctx.env),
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
    /** Programs can get a coupon and partner promotion codes in the payment provider. */
    promotionCodesAvailable: (await promotionCodeIssuer(ctx)) !== null,
  };
});

/** Imports the App Store and Google Play subscriptions (whichever are connected). */
export const importStoreCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  const ctx = getContext();
  return importStoreCatalog(ctx.db, await resolveStoreApis(ctx.db, ctx.env), user.id);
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
    const programId = await createProgram(
      ctx.db,
      await promotionCodeIssuer(getContext()),
      data,
      user.id,
    );
    await announceProgramChange(ctx.db, ctx.jobs, programId);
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
    try {
      if (await ensureProgramCoupon(ctx.db, await promotionCodeIssuer(ctx), programId)) {
        const approved = await approvedPartnerIds(ctx.db, programId);
        await enqueuePromotionCodeJobs(ctx.jobs, approved);
      }
    } finally {
      // The edit is saved even when the provider refuses the coupon (a key without write access).
      await announceProgramChange(ctx.db, ctx.jobs, programId);
      await enqueueStoreOfferSync(ctx.db, ctx.jobs, programId);
    }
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
      await promotionCodeIssuer(getContext()),
      data.id,
      data.archived,
      user.id,
    );
    if (changed && data.archived) await queueProgramEndedEmails(ctx.db, ctx.jobs, data.id);
    if (changed) {
      await enqueueStoreOfferSync(ctx.db, ctx.jobs, data.id);
      await announceProgramChange(ctx.db, ctx.jobs, data.id);
    }
  });

// --- Program materials --------------------------------------------------------------------------
// Text and link materials go through these server functions (staff, like editing a
// program); image uploads go through POST /api/materials (and /api/materials/$id to
// replace), which stream the file in instead of sending bytes through a server fn.

const materialTitleSchema = z.string().trim().min(1).max(MATERIAL_TITLE_MAX);

export const getMaterialsFn = createServerFn({ method: "GET" })
  .validator(z.object({ program: z.string().max(64).optional() }))
  .handler(async ({ data }) => {
    await requireStaff();
    const db = getContext().db;
    const [materials, programRows] = await Promise.all([
      listMaterials(db, data.program),
      listPrograms(db),
    ]);
    return {
      materials,
      programs: programRows.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        destinationUrl: p.destinationUrl,
      })),
    };
  });

export const createMaterialFn = createServerFn({ method: "POST" })
  .validator(
    z.discriminatedUnion("kind", [
      z.object({
        programId: z.string().min(1).max(64),
        kind: z.literal("text"),
        title: materialTitleSchema,
        body: z.string().trim().min(1).max(MATERIAL_BODY_MAX),
      }),
      z.object({
        programId: z.string().min(1).max(64),
        kind: z.literal("link"),
        title: materialTitleSchema,
        url: z.string().trim().min(1).max(MATERIAL_URL_MAX),
      }),
    ]),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    return createMaterial(getContext().db, data, user.id);
  });

export const updateMaterialFn = createServerFn({ method: "POST" })
  .validator(
    z.discriminatedUnion("kind", [
      z.object({
        id: z.string().min(1).max(64),
        kind: z.literal("text"),
        title: materialTitleSchema,
        body: z.string().trim().min(1).max(MATERIAL_BODY_MAX),
      }),
      z.object({
        id: z.string().min(1).max(64),
        kind: z.literal("link"),
        title: materialTitleSchema,
        url: z.string().trim().min(1).max(MATERIAL_URL_MAX),
      }),
      z.object({
        id: z.string().min(1).max(64),
        kind: z.literal("image"),
        title: materialTitleSchema,
      }),
    ]),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const { id: materialId, ...input } = data;
    return updateMaterial(getContext().db, materialId, input, user.id);
  });

export const deleteMaterialFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const user = await requireStaff();
    await deleteMaterial(getContext().db, data.id, user.id);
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

export const getPayouts = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const [config, batches, payable, preview, providers] = await Promise.all([
    readSettings(ctx.db),
    listPayoutBatches(ctx.db),
    payableSummary(ctx.db),
    payoutPreview(ctx.db),
    getPayoutProvidersView({
      db: ctx.db,
      env: ctx.env,
      jobs: ctx.jobs,
      appUrl: ctx.env.APP_URL,
      canEdit: viewer.role === "owner",
    }),
  ]);
  const userIds = [
    ...batches.flatMap((batch) => batch.payouts.flatMap((p) => (p.userId ? [p.userId] : []))),
    ...preview.ready.flatMap((row) => (row.userId ? [row.userId] : [])),
  ];
  // One read for the whole page: who has an open risk hint worth a look before paying.
  const riskHintPartnerIds = await partnersWithOpenRiskFlags(ctx.db, [
    ...preview.ready.map((row) => row.partnerId),
    ...batches.flatMap((batch) => batch.payouts.map((p) => p.partnerId)),
  ]);
  const detailsByUser = await payeeDetailsByUser(
    ctx.db,
    [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET],
    userIds,
  );
  const changes = await unpaidDestinationChanges(ctx.db, userIds);
  const changedAtFor = (userId: string | null) => (userId && changes.get(userId)) || null;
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
    rules: {
      payoutDay: config?.payoutDay ?? null,
      payoutMinimums: config?.payoutMinimums ?? {},
    },
    providers,
    batches: batches.map((batch) => ({
      ...batch,
      payouts: batch.payouts.map(({ userId, ...payout }) => ({
        ...payout,
        estimate: estimateFor(userId, payout.amount, payout.currency),
        payoutDetails: detailsFor(userId),
        hasStructured: hasStructuredFor(userId),
        hasOpenRiskHint: riskHintPartnerIds.has(payout.partnerId),
        payeeChangedAt: changedAtFor(userId),
      })),
    })),
    payable,
    preview: {
      ...preview,
      ready: preview.ready.map(({ userId, ...row }) => ({
        ...row,
        estimate: estimateFor(userId, row.amount, row.currency),
        payoutDetails: detailsFor(userId),
        hasOpenRiskHint: riskHintPartnerIds.has(row.partnerId),
        payeeChangedAt: changedAtFor(userId),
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

// --- Payout channels: API execution (setup actions are in fns/providers.ts) -------------------

/** Owner-only: submits eligible pending payouts in a batch through PayPal or Wise API. */
export const executeBatchPayoutsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      batchId: z.string().min(1).max(64),
      provider: payoutProviderSchema,
      payoutIds: z.array(z.string().min(1).max(64)).max(500).optional(),
      /** The payouts whose account changed, as the owner saw and confirmed them. */
      confirmedChanges: z
        .array(z.object({ payoutId: z.string().min(1).max(64), changedAt: z.date() }))
        .max(500)
        .optional(),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireConfirmedOwner();
    const ctx = getContext();
    return executeBatchViaProvider(
      { db: ctx.db, env: ctx.env, jobs: ctx.jobs },
      {
        batchId: data.batchId,
        provider: data.provider,
        payoutIds: data.payoutIds,
        confirmedChanges: data.confirmedChanges,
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

/** What the install page needs: the snippet's origin, a test code and the last check. */
/** The Integrations page: which payment providers are connected and whether tracking is set up. */
export const getIntegrationsFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  const [status, config] = await Promise.all([
    getAdminOnboardingStatus(ctx.db, ctx.env),
    readSettings(ctx.db),
  ]);
  const liveDomain = liveTrackingDomain(ctx.env, config);
  const savedDomain = config?.trackingDomain ?? (ctx.env.TRACKING_DOMAIN || null);
  const appSettings = appLinkSettingsOf(config);
  const hasAppConfig = Boolean(
    iosReady(appSettings) ||
    androidReady(appSettings) ||
    appleAppSiteAssociation(appSettings) ||
    assetLinks(appSettings),
  );
  const customTemplate = config?.shortLinkTemplate
    ? parseShortLinkTemplate(config.shortLinkTemplate)
    : null;
  const shortLinks = liveDomain
    ? { activeDomain: liveDomain, activeSource: "domain" as const, pending: false }
    : customTemplate
      ? {
          activeDomain: customTemplate.host,
          activeSource: "custom" as const,
          pending: !config?.shortLinkVerifiedAt,
        }
      : savedDomain
        ? { activeDomain: savedDomain, activeSource: null, pending: true }
        : { activeDomain: null, activeSource: null, pending: false };
  return {
    /** Connected and proven, per provider. */
    ready: status.billingProviders,
    /** Saved and switched on, proven or not, per provider. */
    connected: status.billingConnected,
    installDone: status.installDone,
    mobileLinks: {
      ready: Boolean(liveDomain && hasAppConfig),
      started: Boolean(hasAppConfig || savedDomain),
    },
    shortLinks,
  };
});

export const getInstallFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const ctx = getContext();
  const [config, programRows, storeApps, status] = await Promise.all([
    readSettings(ctx.db),
    listPrograms(ctx.db),
    // Only to suggest the app's identifiers.
    storeAppIdentifiers(ctx.db, ctx.env),
    getAdminOnboardingStatus(ctx.db, ctx.env),
  ]);
  const domains = domainsBinding();
  const domain = await trackingDomainData(ctx.env, config, domains);
  const liveDomain = liveTrackingDomain(ctx.env, config);
  const appSettings = appLinkSettingsOf(config);
  const hasAppConfig = Boolean(
    iosReady(appSettings) ||
    androidReady(appSettings) ||
    appleAppSiteAssociation(appSettings) ||
    assetLinks(appSettings),
  );
  const hasAppBilling = APP_BILLING_PROVIDERS.some(
    (provider) => status.billingProviders[provider] || status.billingConnected[provider],
  );
  return {
    appUrl: ctx.env.APP_URL,
    liveTrackingDomain: liveDomain,
    installDone: status.installDone,
    mobileLinksReady: Boolean(liveDomain && hasAppConfig),
    hasAppBilling,
    trackingDomain: {
      ...domain,
      appUrl: ctx.env.APP_URL,
      canEdit: viewer.role === "owner",
      // Hosted without a way to connect domains: saving one would lead nowhere.
      available: Boolean(domain.fromEnvironment || domains || !ctx.env.HOSTING_MANAGE_URL),
    },
    appLinks: {
      settings: appSettings,
      suggested: { iosBundleId: storeApps.ios, androidPackageName: storeApps.android },
      trackingDomain: domain.domain,
      trackingDomainVerified: Boolean(liveDomain),
      appUrl: ctx.env.APP_URL,
      canEdit: viewer.role === "owner",
      appStore: config?.appStoreListing ?? null,
    },
    checkCode: installCheckCode(ctx.env.AUTH_SECRET),
    verifiedAt: config?.installVerifiedAt ?? null,
    verifiedOrigin: config?.installVerifiedOrigin ?? null,
    attributionVerifiedAt: config?.attributionVerifiedAt ?? null,
    landingUrl: programRows.find((program) => program.status === "active")?.destinationUrl ?? null,
    legacyParams: config?.legacyReferralParams ?? [],
    outboundDomains: config?.outboundDomains ?? [],
    webProviders: readyBillingProvidersFor(status.billingProviders, "web"),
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

/** Sets or removes the short-link domain; a hosted instance connects it too. */
export const saveTrackingDomainFn = createServerFn({ method: "POST" })
  .validator(z.object({ domain: z.string().trim().max(300).nullable() }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const { db, env } = getContext();
    await saveTrackingDomain(
      { db, env, domains: domainsBinding() },
      { domain: data.domain, actorUserId: owner.id },
    );
    return { ok: true } as const;
  });

/** What the owner's browser read from the domain (TRACKING_CHECK_PATH). */
export const verifyTrackingDomainFn = createServerFn({ method: "POST" })
  .validator(z.object({ domain: z.string().max(253), token: z.string().max(200) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const { db, env } = getContext();
    return {
      ok: await verifyTrackingDomain(
        { db, authSecret: env.AUTH_SECRET, now: new Date() },
        { ...data, actorUserId: owner.id },
      ),
    };
  });

export const checkShortLinkFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  return checkShortLink(getContext().db, { fetch: globalThis.fetch, now: new Date() });
});

// --- Outbound webhooks --------------------------------------------------------------------------

export const getWebhooks = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  return {
    ...(await listWebhooks(getContext().db)),
    eventTypes: OUTBOUND_EVENT_TYPES,
    chatEventTypes: CHAT_OUTBOUND_EVENT_TYPES,
  };
});

export const createWebhookEndpointFn = createServerFn({ method: "POST" })
  .validator(webhookEndpointInputSchema)
  .handler(async ({ data }) => {
    const user = await requireConfirmedOwner();
    const ctx = getContext();
    const endpoint = await createWebhookEndpoint(
      ctx.db,
      data,
      { userId: user.id },
      { allowPrivate: ctx.env.ALLOW_PRIVATE_WEBHOOK_URLS },
      ctx.env.AUTH_SECRET,
    );
    return endpoint.id;
  });

export const deleteWebhookEndpointFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const user = await requireOwner();
    await deleteWebhookEndpoint(getContext().db, data.id, { userId: user.id });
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

/** The signing secret is derived, not stored; it is shown to the owner on request. Chat
 * destinations have none (their URL is the credential, and it is never shown again). */
export const revealWebhookSecretFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireConfirmedOwner();
    const ctx = getContext();
    const [endpoint] = await ctx.db
      .select({ kind: webhookEndpoints.kind })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, data.id));
    if (endpoint && endpoint.kind !== "webhook") {
      throw new ServiceError("no_signing_secret", "Chat destinations have no signing secret", 400);
    }
    return endpointSecret(ctx.env.AUTH_SECRET, data.id);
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
      previousAuthSecret: ctx.env.PREVIOUS_AUTH_SECRET,
      appUrl: ctx.env.APP_URL,
      fetch: globalThis.fetch,
      now: new Date(),
      allowPrivate: ctx.env.ALLOW_PRIVATE_WEBHOOK_URLS,
    });
  });

// --- Admin API tokens ---------------------------------------------------------------------------

/** Staff may see the tokens (names and prefixes); only the owner creates or revokes them. */
export const getApiTokensFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  return {
    tokens: await listApiTokens(ctx.db),
    scopes: API_SCOPES,
    /** The operator's token from ADMIN_API_TOKEN, if any: its scopes, never the token. */
    operatorScopes: ctx.env.ADMIN_API_TOKEN ? ctx.env.ADMIN_API_TOKEN_SCOPES : null,
  };
});

export const createApiTokenFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().trim().min(1).max(80),
      scopes: z.array(apiScopeSchema).min(1),
      expiresInDays: z.number().int().min(1).max(3650).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireConfirmedOwner();
    return createApiToken(getContext().db, {
      name: data.name,
      scopes: data.scopes,
      expiresAt: data.expiresInDays
        ? new Date(Date.now() + data.expiresInDays * 24 * 60 * 60 * 1000)
        : null,
      actorUserId: user.id,
    });
  });

export const revokeApiTokenFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const user = await requireOwner();
    await revokeApiToken(getContext().db, data.id, user.id);
  });

// --- Settings and team --------------------------------------------------------------------------

export const getSettingsFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const { db, env } = getContext();
  const [values, twoStep] = await Promise.all([getSettings(db), secondFactorStatus(db, viewer.id)]);
  return {
    ...values,
    viewerRole: viewer.role,
    twoStep,
    // Not with the other hosting hints (getHostingEnv): those are readable without signing in.
    hostingPlan: env.HOSTING_PLAN ?? null,
  };
});

export const updateSettingsFn = createServerFn({ method: "POST" })
  .validator(
    // Each page saves its own; what is left out stays as it is.
    z
      .object({
        businessName: productProfileSchema.shape.name,
        websiteUrl: productProfileSchema.shape.websiteUrl,
        logoUrl: z
          .url()
          .max(2048)
          .refine(
            (value) => value.startsWith("https://") || value.startsWith("http://"),
            "must be http(s)",
          )
          .nullable(),
        tagline: productProfileSchema.shape.tagline,
        about: productProfileSchema.shape.about,
        audiences: productProfileSchema.shape.audiences,
        contactEmail: z.email().max(254).nullable(),
        partnerTerms: z.string().trim().max(20_000).nullable(),
        autoApprovePartners: z.boolean(),
        requirePartnerProof: z.boolean(),
        payoutMinimums: z.record(z.string().regex(/^[a-z]{3}$/), z.number().int().min(0)),
        payoutDay: z.number().int().min(1).max(28).nullable(),
        displayCurrency: z.enum(DISPLAY_CURRENCIES).nullable(),
      })
      .partial(),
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
    // The uploaded logo goes when another one, or none, takes its place.
    if (
      data.logoUrl !== undefined &&
      (!data.logoUrl || !isOwnBrandLogoUrl(data.logoUrl, ctx.env.APP_URL))
    ) {
      await ctx.db.delete(brandLogos).where(eq(brandLogos.id, 1));
    }
    // The first rates come now rather than with the next daily run.
    if (data.displayCurrency) await readDisplayCurrency(ctx.db);
    await recordAudit(ctx.db, { type: "settings.updated", actorUserId: user.id });
    await announceInstanceChange(ctx.db, ctx.jobs);
    return { ok: true } as const;
  });

export const addAdminFn = createServerFn({ method: "POST" })
  .validator(z.object({ email: z.email() }))
  .handler(async ({ data }) => {
    const owner = await requireConfirmedOwner();
    const db = getContext().db;
    const email = data.email.toLowerCase();
    // Pre-creating the user means their first magic-link sign-in lands on an admin account.
    await db
      .insert(users)
      .values({ id: createId("usr"), email, role: "admin" })
      .onConflictDoUpdate({ target: [users.email, users.tenantId], set: { role: "admin" } });
    await recordAudit(db, { type: "team.admin_added", actorUserId: owner.id, data: { email } });
  });

export const removeAdminFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    const owner = await requireConfirmedOwner();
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
