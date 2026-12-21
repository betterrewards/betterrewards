import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { promotionCodeIssuer } from "../billing/connectors";
import { webhookEndpoints } from "../db/schema/index";
import { recordAudit } from "../services/audit";
import {
  applicationInputSchema,
  notifyApplication,
  submitApplication,
} from "../services/applications";
import { partnerAgreement } from "../services/branding";
import { deliverWebhooksSoon } from "../services/change-events";
import { notFound, ServiceError } from "../services/errors";
import {
  dailyReport,
  instanceCapabilities,
  listPartnerMemberships,
  partnerAccountSummary,
  productProfileFromSettings,
  programTerms,
  readLastAdminActiveAt,
} from "../services/instance-info";
import { readSettings } from "../services/settings";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  endpointSecret,
  webhookEndpointInputSchema,
} from "../services/webhooks";
import { type ApiRequest, apiJson, readJsonBody, readQuery } from "./handler";
import { dailyReportQuerySchema, partnerListQuerySchema } from "./schemas";

// The Admin API's endpoints, one function each; routes under src/routes/api/v1/ mount them
// with apiHandler and their scope. Responses follow the schemas in schemas.ts.

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest range one daily report request covers. */
export const MAX_REPORT_DAYS = 92;

const camelKey = (key: string) =>
  key.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
const camelKeys = (value: unknown): unknown =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [camelKey(key), entry]))
    : value;

function encodeCursor(cursor: { updatedAt: Date; id: string }): string {
  return Buffer.from(`${cursor.updatedAt.toISOString()}|${cursor.id}`).toString("base64url");
}

function decodeCursor(value: string): { updatedAt: Date; id: string } {
  const [time, id] = Buffer.from(value, "base64url").toString("utf8").split("|");
  const updatedAt = new Date(time ?? "");
  if (!id || Number.isNaN(updatedAt.getTime())) {
    throw new ServiceError("invalid_cursor", "Pass next_cursor from the previous page");
  }
  return { updatedAt, id };
}

export async function getInstance({ ctx }: ApiRequest) {
  const [settings, capabilities, agreement, lastAdminActiveAt] = await Promise.all([
    readSettings(ctx.db),
    instanceCapabilities(ctx.db, ctx.env),
    partnerAgreement(ctx.db),
    readLastAdminActiveAt(ctx.db),
  ]);
  return apiJson({
    apiVersion: "1",
    appUrl: ctx.env.APP_URL,
    product: productProfileFromSettings(settings ?? undefined, ctx.env.APP_URL),
    capabilities,
    partnerAgreement: agreement,
    lastAdminActiveAt: lastAdminActiveAt?.toISOString() ?? null,
  });
}

export async function listPrograms({ ctx }: ApiRequest) {
  return apiJson({ programs: await programTerms(ctx.db, ctx.env.APP_URL) });
}

export async function listPartners({ ctx, request }: ApiRequest) {
  const query = readQuery(request, partnerListQuerySchema);
  const page = await listPartnerMemberships(ctx.db, {
    source: query.source,
    programId: query.program_id,
    updatedSince: query.updated_since ? new Date(query.updated_since) : undefined,
    cursor: query.cursor ? decodeCursor(query.cursor) : undefined,
    limit: query.limit,
  });
  return apiJson({
    partners: page.partners,
    nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
  });
}

export async function getPartnerSummary({ ctx, params }: ApiRequest) {
  const summary = await partnerAccountSummary(ctx.db, ctx.env, params.partnerId ?? "");
  if (!summary) throw new ServiceError("not_found", "Partner not found", 404);
  return apiJson(summary);
}

export async function getDailyReport({ ctx, request }: ApiRequest) {
  const query = readQuery(request, dailyReportQuerySchema);
  const from = new Date(`${query.from}T00:00:00.000Z`);
  const to = new Date(`${query.to}T00:00:00.000Z`);
  const count = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
  if (count < 1 || count > MAX_REPORT_DAYS) {
    throw new ServiceError(
      "invalid_range",
      `from must be on or before to, at most ${MAX_REPORT_DAYS} days apart`,
    );
  }
  const days = [];
  for (let index = 0; index < count; index++) {
    days.push(await dailyReport(ctx.db, new Date(from.getTime() + index * DAY_MS)));
  }
  return apiJson({ days });
}

const endpointView = (endpoint: typeof webhookEndpoints.$inferSelect) => ({
  id: endpoint.id,
  url: endpoint.url,
  description: endpoint.description,
  eventTypes: endpoint.eventTypes,
  enabled: endpoint.enabled,
  createdAt: endpoint.createdAt,
});

export async function listWebhookEndpoints({ ctx }: ApiRequest) {
  // The Admin API manages signed webhooks only; chat destinations live in the console.
  const rows = await ctx.db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.kind, "webhook"))
    .orderBy(asc(webhookEndpoints.createdAt));
  return apiJson({ endpoints: rows.map(endpointView) });
}

/** Webhook endpoints only: no `kind`, so a chat destination cannot be created (or listed) here. */
const webhookCreateSchema = z.strictObject({
  url: webhookEndpointInputSchema.shape.url,
  description: webhookEndpointInputSchema.shape.description.default(null),
  eventTypes: webhookEndpointInputSchema.shape.eventTypes.default([]),
});

/** The request body schemas, camelCase; the API takes them in snake_case (see openapi.ts). */
export const requestBodies = {
  webhookEndpoint: webhookCreateSchema,
  application: applicationInputSchema,
};

const snakeBody = <T extends z.ZodType>(schema: T) => z.preprocess(camelKeys, schema);

export async function createWebhookEndpointRoute({ ctx, request, caller }: ApiRequest) {
  const input = await readJsonBody(request, snakeBody(webhookCreateSchema));
  const endpoint = await createWebhookEndpoint(
    ctx.db,
    { ...input, kind: "webhook" },
    { userId: null, tokenId: caller.tokenId },
    { allowPrivate: ctx.env.ALLOW_PRIVATE_WEBHOOK_URLS },
    ctx.env.AUTH_SECRET,
  );
  return apiJson(
    { ...endpointView(endpoint), secret: endpointSecret(ctx.env.AUTH_SECRET, endpoint.id) },
    { status: 201 },
  );
}

export async function deleteWebhookEndpointRoute({ ctx, params, caller }: ApiRequest) {
  const [endpoint] = await ctx.db
    .select({ kind: webhookEndpoints.kind })
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, params.endpointId ?? ""));
  if (!endpoint || endpoint.kind !== "webhook") throw notFound("Webhook endpoint");
  await deleteWebhookEndpoint(ctx.db, params.endpointId ?? "", {
    userId: null,
    tokenId: caller.tokenId,
  });
  return new Response(null, { status: 204 });
}

export async function createApplication({ ctx, request, caller }: ApiRequest) {
  const input = await readJsonBody(request, snakeBody(applicationInputSchema));
  const { partner, created } = await submitApplication(
    ctx.db,
    await promotionCodeIssuer(ctx),
    input,
  );
  if (created) {
    await recordAudit(ctx.db, {
      type: "application.received",
      subjectType: "partner",
      subjectId: partner.id,
      data: { source: input.source, apiToken: caller.tokenId ?? "env" },
    });
    await notifyApplication(ctx.jobs, partner);
  }
  await deliverWebhooksSoon(ctx.db, ctx.jobs);
  return apiJson(
    { partnerId: partner.id, programId: partner.programId, status: partner.status, created },
    { status: created ? 201 : 200 },
  );
}
