import { z } from "zod";
import { requestBodies } from "./endpoints";
import { partnerNameSchema, payeeBodySchema } from "./partners";
import {
  applicationSchema,
  createdWebhookEndpointSchema,
  dailyReportQuerySchema,
  dailyReportSchema,
  errorSchema,
  instanceSchema,
  partnerAnalyticsQuerySchema,
  partnerAnalyticsSchema,
  partnerCommissionsSchema,
  partnerListQuerySchema,
  partnerListSchema,
  partnerMaterialsSchema,
  partnerPayoutsSchema,
  partnerSummarySchema,
  payeeSchema,
  programListSchema,
  webhookEndpointListSchema,
} from "./schemas";
import { API_SCOPES, type ApiScope } from "./scopes";

// The Admin API's OpenAPI 3.1 document, served at /api/v1/openapi.json. Built from the same zod
// schemas the endpoints use, so it cannot drift from what they accept and return.

type JsonSchema = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const snakeKey = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** A camelCase request schema's JSON Schema with snake_case property names. */
function snakeProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(snakeProperties);
  if (!schema || typeof schema !== "object") return schema;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "properties" && value && typeof value === "object") {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [snakeKey(name), snakeProperties(entry)]),
      );
    } else if (key === "required" && Array.isArray(value)) {
      out[key] = value.map((name) => (typeof name === "string" ? snakeKey(name) : name));
    } else {
      out[key] = snakeProperties(value);
    }
  }
  return out;
}

const pathParameter = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
});

const errors = (...statuses: number[]) =>
  Object.fromEntries(
    [401, 403, 429, ...statuses].map((status) => [
      String(status),
      { $ref: `#/components/responses/Error` },
    ]),
  );

/** An operation on one partner that answers 204. */
const noContent = (scope: ApiScope, statuses: number[]) => ({
  security: [{ bearer: [scope] }],
  parameters: [pathParameter("partner_id")],
  responses: { "204": { description: "Done" }, ...errors(...statuses) },
});

function schemaBuilder(definitions: JsonSchema) {
  /** Inline JSON Schema for `schema`; schemas with a meta id go to components and are referenced. */
  function jsonSchema(schema: z.ZodType, io: "input" | "output" = "output"): JsonSchema {
    const generated = z.toJSONSchema(schema as z.core.$ZodType, {
      io,
      target: "draft-2020-12",
      unrepresentable: "any",
    });
    // Nested schemas with an id land in $defs; OpenAPI keeps them in components.
    const parsed: unknown = JSON.parse(
      JSON.stringify(generated).replaceAll('"#/$defs/', '"#/components/schemas/'),
    );
    if (!isRecord(parsed)) throw new Error("zod produced no JSON Schema object");
    const { $defs, ...rest } = parsed;
    if (isRecord($defs)) Object.assign(definitions, $defs);
    delete rest.$schema;
    const id = z.globalRegistry.get(schema)?.id;
    if (id) {
      const ref = `#/components/schemas/${id}`;
      // A root schema with an id comes back as a $ref to its own $defs entry, which was copied
      // above; writing that $ref over it would make the component refer to itself.
      if (rest.$ref !== ref) definitions[id] = rest;
      return { $ref: ref };
    }
    return rest;
  }

  function queryParameters(schema: z.ZodObject) {
    const json = jsonSchema(schema, "input") as { properties?: JsonSchema; required?: string[] };
    return Object.entries(json.properties ?? {}).map(([name, entry]) => ({
      name,
      in: "query",
      required: json.required?.includes(name) ?? false,
      schema: entry,
    }));
  }

  const jsonBody = (schema: z.ZodType) => ({
    required: true,
    content: { "application/json": { schema: snakeProperties(jsonSchema(schema, "input")) } },
  });

  function operation(input: {
    summary: string;
    scope: ApiScope;
    response: z.ZodType;
    status?: number;
    parameters?: unknown[];
    body?: z.ZodType;
    errors?: number[];
    description?: string;
  }) {
    return {
      summary: input.summary,
      ...(input.description ? { description: input.description } : {}),
      security: [{ bearer: [input.scope] }],
      ...(input.parameters ? { parameters: input.parameters } : {}),
      ...(input.body ? { requestBody: jsonBody(input.body) } : {}),
      responses: {
        [String(input.status ?? 200)]: {
          description: "OK",
          content: { "application/json": { schema: jsonSchema(input.response) } },
        },
        ...errors(...(input.errors ?? [])),
      },
    };
  }
  return { jsonSchema, jsonBody, queryParameters, operation };
}

/** Built per request: a few milliseconds, and nothing kept between requests. */
export function openApiDocument(): JsonSchema {
  const definitions: JsonSchema = {};
  const { queryParameters, operation, jsonSchema, jsonBody } = schemaBuilder(definitions);
  const paths = {
    "/instance": {
      get: operation({
        summary: "The product, its verified capabilities and the partner agreement version",
        scope: "read:instance",
        response: instanceSchema,
      }),
    },
    "/programs": {
      get: operation({
        summary: "Every program and its terms",
        scope: "read:programs",
        response: programListSchema,
      }),
    },
    "/partners": {
      get: operation({
        summary: "Partner memberships, oldest change first",
        description:
          "Follow changes with updated_since (allow a minute of overlap) or page with next_cursor.",
        scope: "read:partners",
        response: partnerListSchema,
        parameters: queryParameters(partnerListQuerySchema),
        errors: [400],
      }),
    },
    "/partners/{partner_id}/summary": {
      get: operation({
        summary: "The partner account behind one membership: balances, links and stats",
        scope: "read:partners",
        response: partnerSummarySchema,
        parameters: [pathParameter("partner_id")],
        errors: [404],
      }),
    },
    "/partners/{partner_id}": {
      patch: {
        summary: "Rename the partner account, in every program it belongs to",
        ...noContent("write:partner-accounts", [400, 404, 409]),
        requestBody: jsonBody(partnerNameSchema),
      },
    },
    "/partners/{partner_id}/commissions": {
      get: operation({
        summary: "One membership's commissions, newest first",
        scope: "read:partners",
        response: partnerCommissionsSchema,
        parameters: [pathParameter("partner_id")],
        errors: [404],
      }),
    },
    "/partners/{partner_id}/payouts": {
      get: operation({
        summary: "One membership's payouts, and when money on hold will be paid",
        scope: "read:partners",
        response: partnerPayoutsSchema,
        parameters: [pathParameter("partner_id")],
        errors: [404],
      }),
    },
    "/partners/{partner_id}/analytics": {
      get: operation({
        summary: "One membership's clicks, customers and sales over 7, 30 or 90 days",
        scope: "read:partners",
        response: partnerAnalyticsSchema,
        parameters: [pathParameter("partner_id"), ...queryParameters(partnerAnalyticsQuerySchema)],
        errors: [400, 404],
      }),
    },
    "/partners/{partner_id}/materials": {
      get: operation({
        summary: "Texts, links and images the program offers this partner",
        description: "Empty until the partner is approved, and once they left.",
        scope: "read:partners",
        response: partnerMaterialsSchema,
        parameters: [pathParameter("partner_id")],
        errors: [404],
      }),
    },
    "/partners/{partner_id}/materials/{material_id}/image": {
      get: {
        summary: "An image material's bytes",
        security: [{ bearer: ["read:partners"] }],
        parameters: [pathParameter("partner_id"), pathParameter("material_id")],
        responses: {
          "200": {
            description: "The image",
            content: { "image/*": { schema: { type: "string", format: "binary" } } },
          },
          ...errors(404),
        },
      },
    },
    "/partners/{partner_id}/payee": {
      get: operation({
        summary: "How the partner account is paid, masked, and the methods the owner supports",
        scope: "write:partner-accounts",
        response: payeeSchema,
        parameters: [pathParameter("partner_id")],
        errors: [404],
      }),
      put: operation({
        summary: "Set how the partner account is paid, in every program it belongs to",
        description:
          "Stored encrypted and never returned in full. Creates the account when the partner has not signed in here yet, so send this only for someone who proved they own the partner's email address.",
        scope: "write:partner-accounts",
        body: payeeBodySchema,
        response: payeeSchema,
        parameters: [pathParameter("partner_id")],
        errors: [400, 404, 409],
      }),
    },
    "/partners/{partner_id}/leave": {
      post: {
        summary: "Leave the membership's program; what was earned is still paid",
        ...noContent("write:partner-accounts", [404, 409]),
      },
    },
    "/partners/{partner_id}/account": {
      delete: {
        summary: "Delete the partner account and its personal data; refused while money is owed",
        ...noContent("write:partner-accounts", [404, 409]),
      },
    },
    "/reports/daily": {
      get: operation({
        summary: "Counts per UTC day, at most 92 days",
        scope: "read:reports",
        response: dailyReportSchema,
        parameters: queryParameters(dailyReportQuerySchema),
        errors: [400],
      }),
    },
    "/webhook-endpoints": {
      get: operation({
        summary: "Webhook endpoints",
        scope: "write:webhooks",
        response: webhookEndpointListSchema,
      }),
      post: operation({
        summary: "Add a webhook endpoint; the response holds its signing secret",
        scope: "write:webhooks",
        body: requestBodies.webhookEndpoint,
        response: createdWebhookEndpointSchema,
        status: 201,
        errors: [400],
      }),
    },
    "/webhook-endpoints/{endpoint_id}": {
      delete: {
        summary: "Remove a webhook endpoint",
        security: [{ bearer: ["write:webhooks"] }],
        parameters: [pathParameter("endpoint_id")],
        responses: { "204": { description: "Removed" }, ...errors(404) },
      },
    },
    "/applications": {
      post: operation({
        summary: "Send a partner application; it becomes a membership the owner reviews",
        description:
          "Idempotent on (source, source_ref, program_id): a repeat answers 200 with the same partner.",
        scope: "write:applications",
        body: requestBodies.application,
        response: applicationSchema,
        status: 201,
        errors: [400, 404, 409],
      }),
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Better Rewards Admin API",
      version: "1",
      description:
        "Read an instance's programs, partners and reports, receive change webhooks and send partner applications. JSON with snake_case keys. Authenticate with an API token from Settings → API as a Bearer token.",
    },
    servers: [{ url: "/api/v1" }],
    paths,
    components: {
      securitySchemes: {
        bearer: {
          type: "http",
          scheme: "bearer",
          description: `Scopes: ${API_SCOPES.join(", ")}`,
        },
      },
      responses: {
        Error: {
          description: "An error",
          content: { "application/json": { schema: jsonSchema(errorSchema) } },
        },
      },
      schemas: definitions,
    },
  };
}
