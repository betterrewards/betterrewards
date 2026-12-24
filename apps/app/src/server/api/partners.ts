import { z } from "zod";
import { promotionCodeIssuer } from "../billing/connectors";
import { getAvailablePayeeMethods } from "../payout-providers/registry";
import { deleteAccount, leaveProgram, renamePartner } from "../services/account";
import { analyticsReport } from "../services/analytics";
import { deliverWebhooksSoon } from "../services/change-events";
import { notFound } from "../services/errors";
import { listOfferedMaterials, loadMaterialBytes } from "../services/materials";
import { findMembership, membershipPayouts, partnerAccountId } from "../services/partner-access";
import {
  getPayeeDetails,
  maskedPayeeSummary,
  payeeInputSchema,
  queuePayeeChangedEmail,
  savePayeeDetails,
} from "../services/payees";
import { listEntries } from "../services/queries";
import { type ApiRequest, apiJson, camelCase, readJsonBody, readQuery } from "./handler";
import { partnerAnalyticsQuerySchema } from "./schemas";

// The Admin API's view of one partner, for a partner console that runs outside this app. The
// caller has signed the partner in; the membership in the path names the account. Statements and
// the account's data export stay here: they hold payout details, and the partner opens them with
// their own session.

const membershipOf = ({ ctx, params }: ApiRequest) =>
  findMembership(ctx.db, params.partnerId ?? "");

const accountOf = ({ ctx, params }: ApiRequest) => partnerAccountId(ctx.db, params.partnerId ?? "");

export async function getPartnerCommissions(input: ApiRequest) {
  const { partner } = await membershipOf(input);
  const entries = await listEntries(input.ctx.db, {
    partnerId: partner.id,
    limit: 200,
    forPartner: true,
  });
  return apiJson({
    commissions: entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      state: entry.state,
      voidReason: entry.voidReason,
      currency: entry.currency,
      amount: entry.amount,
      revenue: entry.revenue,
      products: entry.products,
      source: entry.source,
      renewal: entry.renewal,
      test: entry.test,
      availableAt: entry.availableAt,
      createdAt: entry.createdAt,
    })),
  });
}

export async function getPartnerPayouts(input: ApiRequest) {
  const { partner } = await membershipOf(input);
  return apiJson(await membershipPayouts(input.ctx.db, partner.id));
}

const ANALYTICS_DAYS = { "7": 7, "30": 30, "90": 90 } as const;

export async function getPartnerAnalytics(input: ApiRequest) {
  const { partner } = await membershipOf(input);
  const { days } = readQuery(input.request, partnerAnalyticsQuerySchema);
  const report = await analyticsReport(input.ctx.db, {
    days: ANALYTICS_DAYS[days],
    now: new Date(),
    partnerIds: [partner.id],
  });
  const { totals } = report;
  return apiJson({
    from: report.from,
    to: report.to,
    days: report.days,
    totals: {
      clicks: totals.clicks,
      visits: totals.visits,
      signups: totals.signups,
      customers: totals.customers,
      linkCustomers: totals.linkCustomers,
      conversions: totals.conversions,
      money: totals.money,
    },
    daily: report.daily.map(({ day, clicks, visits }) => ({ day, clicks, visits })),
    referrers: report.referrers.map((row) => ({ host: row.referrerHost, visits: row.visits })),
    channels: report.channels.map((row) => ({ channel: row.channel, visits: row.visits })),
  });
}

/** The program's materials while the partner earns in it; none before approval or after leaving. */
async function offeredMaterials(input: ApiRequest) {
  const { partner, program, earning } = await membershipOf(input);
  return earning && !partner.leftAt
    ? listOfferedMaterials(input.ctx.db, program.id, program.destinationUrl)
    : [];
}

export async function getPartnerMaterials(input: ApiRequest) {
  return apiJson({
    materials: (await offeredMaterials(input)).map((material) => ({
      id: material.id,
      kind: material.kind,
      title: material.title,
      body: material.body,
      url: material.url,
      mimeType: material.mimeType,
      sizeBytes: material.sizeBytes,
      updatedAt: material.updatedAt,
    })),
  });
}

export async function getPartnerMaterialImage(input: ApiRequest) {
  const material = (await offeredMaterials(input)).find(
    (row) => row.id === input.params.materialId && row.kind === "image",
  );
  const data = material && (await loadMaterialBytes(input.ctx.db, material.id));
  if (!data || !material.mimeType) throw notFound("Material");
  return new Response(data, {
    headers: {
      "content-type": material.mimeType,
      "content-length": String(data.byteLength),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/** Enough to recognize the payout method by. Structured details are masked when they are saved. */
async function payeeResponse({ ctx }: ApiRequest, userId: string | null) {
  const [payee, availableMethods] = await Promise.all([
    userId
      ? getPayeeDetails(ctx.db, [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET], userId)
      : null,
    getAvailablePayeeMethods(ctx.db, ctx.env),
  ]);
  return apiJson({
    payee: payee && {
      method: payee.method,
      summary: maskedPayeeSummary(payee),
      updatedAt: payee.updatedAt,
    },
    availableMethods,
  });
}

export async function getPartnerPayee(input: ApiRequest) {
  const { partner } = await membershipOf(input);
  return payeeResponse(input, partner.userId);
}

/** The payout method's request body, in camelCase; the API takes it in snake_case. */
export const payeeBodySchema = payeeInputSchema;

export async function savePartnerPayee(input: ApiRequest) {
  const { ctx, request, caller } = input;
  const body = await readJsonBody(request, z.preprocess(camelCase, payeeBodySchema));
  const userId = await accountOf(input);
  const allowedMethods = await getAvailablePayeeMethods(ctx.db, ctx.env);
  const { destinationChanged } = await savePayeeDetails(ctx.db, ctx.env.AUTH_SECRET, userId, body, {
    allowedMethods,
    apiToken: caller.tokenId ?? "env",
    previousAuthSecret: ctx.env.PREVIOUS_AUTH_SECRET,
  });
  // The console partners use instead of this app's (PARTNER_PORTAL_URL, with the token the host
  // set) tells them itself: once, for a method it may send to many instances.
  const toldElsewhere = caller.tokenId === null && ctx.env.PARTNER_PORTAL_URL !== undefined;
  if (destinationChanged && !toldElsewhere) await queuePayeeChangedEmail(ctx.jobs, userId);
  return payeeResponse(input, userId);
}

const done = () => new Response(null, { status: 204 });

export const partnerNameSchema = z.object({ name: z.string().trim().min(1).max(120) });

/** Renames the account, in every program it belongs to. */
export async function updatePartner(input: ApiRequest) {
  const { name } = await readJsonBody(input.request, partnerNameSchema);
  await renamePartner(input.ctx.db, await accountOf(input), name);
  await deliverWebhooksSoon(input.ctx.db, input.ctx.jobs);
  return done();
}

export async function leavePartnerProgram(input: ApiRequest) {
  const { ctx } = input;
  const { program } = await membershipOf(input);
  await leaveProgram(ctx.db, await promotionCodeIssuer(ctx), await accountOf(input), program.id);
  await deliverWebhooksSoon(ctx.db, ctx.jobs);
  return done();
}

export async function deletePartnerAccount(input: ApiRequest) {
  const { ctx } = input;
  await deleteAccount(ctx.db, await promotionCodeIssuer(ctx), await accountOf(input));
  await deliverWebhooksSoon(ctx.db, ctx.jobs);
  return done();
}
