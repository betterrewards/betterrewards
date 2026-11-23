import { createId } from "@betterrewards/core";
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
import { requireOwner, requireStaff } from "../auth/session.server";
import { getContext, stripeWebhookUrl } from "../context";
import { settings, users, webhookEndpoints } from "../db/schema/index";
import { QUEUES } from "../queue";
import {
  programCodeIssues,
  queueProgramEndedEmails,
  setProgramArchived,
} from "../services/program-lifecycle";
import { recordAudit } from "../services/audit";
import { getPayeeDetails } from "../services/payees";
import { checkStripe, importCatalog } from "../services/catalog";
import { ServiceError } from "../services/errors";
import { voidEntry } from "../services/ledger";
import {
  addReferralCode,
  createPartner,
  ensurePromotionCode,
  mapPromotionCode,
  setPartnerOverride,
  setPartnerStatus,
} from "../services/partners";
import { createPayoutBatch, markPayoutFailed, markPayoutPaid } from "../services/payouts";
import {
  createProgram,
  listPrograms,
  programInputSchema,
  updateProgram,
} from "../services/programs";
import {
  adminOverview,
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
import { endpointSecret, OUTBOUND_EVENT_TYPES } from "../services/webhooks";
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
    }),
  )
  .handler(async ({ data }) => {
    await requireStaff();
    const { db } = getContext();
    const [conversions, programOptions] = await Promise.all([
      listConversions(db, { programId: data.program, state: data.state }),
      analyticsPrograms(db),
    ]);
    return { conversions, programs: programOptions };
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
  const { db } = getContext();
  const [overview, checklist] = await Promise.all([
    adminOverview(db, new Date()),
    adminChecklist(db),
  ]);
  return { ...overview, checklist };
});

// --- Partners ----------------------------------------------------------------------------------

export const getPartners = createServerFn({ method: "GET" })
  .validator(
    z.object({ status: z.enum(["pending", "approved", "rejected", "suspended"]).optional() }),
  )
  .handler(async ({ data }) => {
    await requireStaff();
    const db = getContext().db;
    const [partners, programs] = await Promise.all([
      listPartners(db, data.status),
      listPrograms(db),
    ]);
    return {
      partners,
      programs: programs.map((p) => ({ id: p.id, name: p.name, status: p.status })),
    };
  });

export const getPartner = createServerFn({ method: "GET" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    const detail = await partnerDetail(ctx.db, data.id);
    if (!detail) throw new ServiceError("not_found", "Partner not found", 404);
    const payee = detail.partner.userId
      ? await getPayeeDetails(ctx.db, ctx.env.AUTH_SECRET, detail.partner.userId)
      : null;
    return { ...detail, payee, trackingDomain: ctx.env.TRACKING_DOMAIN ?? null };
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
      ctx.account,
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
    return partnerId;
  });

export const setPartnerStatusFn = createServerFn({ method: "POST" })
  .validator(id.extend({ status: z.enum(["approved", "rejected", "suspended"]) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    await setPartnerStatus(ctx.db, ctx.account, data.id, data.status, user.id);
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
    await mapPromotionCode(ctx.db, ctx.account, data.id, data.stripePromotionCodeId, user.id);
  });

export const createPromotionCodeFn = createServerFn({ method: "POST" })
  .validator(id)
  .handler(async ({ data }) => {
    await requireStaff();
    const ctx = getContext();
    const result = await ensurePromotionCode(ctx.db, ctx.account, data.id);
    if (!result) {
      throw new ServiceError(
        "not_available",
        "The partner must be approved and the program must have a discount (and STRIPE_API_KEY set)",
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
  return {
    programs: programs.map((program) => ({
      ...program,
      codesStuckOn: codeIssues.get(program.id)?.stuckOn ?? 0,
      codesStuckOff: codeIssues.get(program.id)?.stuckOff ?? 0,
    })),
    catalog,
    stripeConfigured: ctx.account !== null,
  };
});

export const createProgramFn = createServerFn({ method: "POST" })
  .validator(programInputSchema)
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    return createProgram(ctx.db, ctx.account, data, user.id);
  });

export const updateProgramFn = createServerFn({ method: "POST" })
  .validator(programInputSchema.omit({ discount: true, slug: true }).extend(id.shape))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const { id: programId, ...input } = data;
    await updateProgram(getContext().db, programId, input, user.id);
  });

export const archiveProgramFn = createServerFn({ method: "POST" })
  .validator(id.extend({ archived: z.boolean() }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const { changed } = await setProgramArchived(
      ctx.db,
      ctx.account,
      data.id,
      data.archived,
      user.id,
    );
    if (changed && data.archived) await queueProgramEndedEmails(ctx.db, ctx.jobs, data.id);
  });

// --- Ledger and payouts -------------------------------------------------------------------------

export const getEntries = createServerFn({ method: "GET" })
  .validator(z.object({ state: z.enum(["pending", "approved", "paid", "void"]).optional() }))
  .handler(async ({ data }) => {
    await requireStaff();
    return listEntries(getContext().db, { state: data.state, limit: 300 });
  });

export const voidEntryFn = createServerFn({ method: "POST" })
  .validator(id.extend({ reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }) => {
    const user = await requireStaff();
    await voidEntry(getContext().db, data.id, data.reason, user.id);
  });

export const getPayouts = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const db = getContext().db;
  const [batches, payable] = await Promise.all([listPayoutBatches(db), payableSummary(db)]);
  return { batches, payable };
});

export const createPayoutBatchFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  return createPayoutBatch(getContext().db, { actorUserId: user.id, now: new Date() });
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
    await markPayoutFailed(getContext().db, data.id, {
      error: data.error,
      actorUserId: user.id,
      now: new Date(),
    });
  });

// --- Stripe -------------------------------------------------------------------------------------

export const getStripeSetup = createServerFn({ method: "GET" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  const [config] = await ctx.db.select().from(settings);
  const [events, catalog] = await Promise.all([listStripeEvents(ctx.db, 50), listCatalog(ctx.db)]);
  return {
    webhookUrl: stripeWebhookUrl(ctx.env.APP_URL),
    requiredEvents: HANDLED_STRIPE_EVENTS,
    apiKeyConfigured: Boolean(ctx.env.STRIPE_API_KEY),
    webhookSecretConfigured: Boolean(ctx.env.STRIPE_WEBHOOK_SECRET),
    permissions: config?.stripePermissions ?? null,
    checkedAt: config?.stripePermissionsCheckedAt ?? null,
    events,
    catalog,
  };
});

export const checkStripeFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  if (!ctx.account) throw new ServiceError("stripe_not_configured", "STRIPE_API_KEY is not set");
  return checkStripe(ctx.db, ctx.account);
});

export const importCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  const ctx = getContext();
  if (!ctx.account) throw new ServiceError("stripe_not_configured", "STRIPE_API_KEY is not set");
  return importCatalog(ctx.db, ctx.account, user.id);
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
        .refine((url) => url.startsWith("https://") || url.startsWith("http://"), "http(s) only"),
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

// --- Settings and team --------------------------------------------------------------------------

export const getSettingsFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  return { ...(await getSettings(getContext().db)), viewerRole: viewer.role };
});

export const updateSettingsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      businessName: z.string().trim().max(120),
      autoApprovePartners: z.boolean(),
      payoutMinimums: z.record(z.string().regex(/^[a-z]{3}$/), z.number().int().min(0)),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireOwner();
    const db = getContext().db;
    await db.update(settings).set(data);
    await recordAudit(db, { type: "settings.updated", actorUserId: user.id });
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
