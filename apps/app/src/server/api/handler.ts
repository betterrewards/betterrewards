import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { type AppContext, getContext } from "../context";
import {
  BodyTooLargeError,
  clientIp,
  errorResponse,
  json,
  readBodyBytes,
  tooManyRequests,
} from "../http";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { ServiceError } from "../services/errors";
import type { ApiScope } from "./scopes";
import { type ApiCaller, authenticateApiToken } from "./tokens";

// The Admin API's request pipeline (routes under /api/v1/). A bearer token only: a session
// cookie never authenticates here, which is why these routes may skip the CSRF check
// (start.ts). Bodies and responses are JSON with snake_case keys.

const MAX_BODY_BYTES = 64 * 1024;

/** What an endpoint needs from the app context. */
export type ApiContext = Pick<AppContext, "env" | "db" | "jobs">;

export type ApiRequest = {
  request: Request;
  params: Record<string, string>;
  caller: ApiCaller;
  ctx: ApiContext;
};

export type ApiEndpoint = (input: ApiRequest) => Promise<Response>;

/** Wraps an Admin API route handler: authenticates, checks `scope`, limits and maps errors. */
export function apiHandler(
  scope: ApiScope,
  endpoint: ApiEndpoint,
): (input: { request: Request; params?: Record<string, string> }) => Promise<Response> {
  return ({ request, params = {} }) => {
    const ctx = getContext();
    return runApiRequest({
      ctx,
      request,
      params,
      scope,
      endpoint,
      clientIp: () =>
        clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS),
    });
  };
}

/** One Admin API request, given its context (apiHandler in routes, the tests directly). */
export async function runApiRequest(input: {
  ctx: ApiContext;
  request: Request;
  params: Record<string, string>;
  scope: ApiScope;
  endpoint: ApiEndpoint;
  clientIp: () => string;
}): Promise<Response> {
  const { ctx, request, params, scope } = input;
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  const caller = match?.[1] ? await authenticateApiToken(ctx.db, ctx.env, match[1]) : null;
  if (!caller) {
    const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.adminApiAuth, input.clientIp());
    if (!limit.allowed) return tooManyRequests(limit);
    return errorResponse(401, "unauthorized", "Send a valid API token as a Bearer token", {
      headers: { "www-authenticate": 'Bearer realm="betterrewards"' },
    });
  }
  if (!caller.scopes.includes(scope)) {
    return errorResponse(403, "insufficient_scope", `This token lacks the ${scope} scope`);
  }
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.adminApi, caller.tokenId ?? "env");
  if (!limit.allowed) return tooManyRequests(limit);
  try {
    return await input.endpoint({ request, params, caller, ctx });
  } catch (error) {
    if (error instanceof ServiceError) {
      return errorResponse(error.status, error.code, error.message);
    }
    if (error instanceof z.ZodError) {
      return json(
        {
          error: {
            code: "invalid_request",
            message: "The request is not valid",
            issues: error.issues.map((issue) => ({
              path: issue.path
                .map((part) => (typeof part === "string" ? snakeKey(part) : String(part)))
                .join("."),
              message: issue.message,
            })),
          },
        },
        { status: 400 },
      );
    }
    throw error;
  }
}

/** Parses the JSON body against `schema`; throws for the handler to answer 400 / 413. */
export async function readJsonBody<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.output<T>> {
  let text: string;
  try {
    text = new TextDecoder().decode(await readBodyBytes(request, MAX_BODY_BYTES));
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      throw new ServiceError("payload_too_large", "The body must be 64 KB or smaller", 413);
    }
    throw new ServiceError("invalid_body", "Could not read the body");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ServiceError("invalid_body", "The body must be JSON");
  }
  return schema.parse(value);
}

/** Parses the query string against `schema`. */
export function readQuery<T extends z.ZodType>(request: Request, schema: T): z.output<T> {
  return schema.parse(Object.fromEntries(new URL(request.url).searchParams));
}

const snakeKey = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** Deep copy with camelCase keys in snake_case and dates as ISO strings. */
export function snakeCase(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(snakeCase);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [snakeKey(key), snakeCase(entry)]),
    );
  }
  return value;
}

/** Deep copy with snake_case keys in camelCase, for request bodies. */
export function camelCase(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelCase);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase()),
        camelCase(entry),
      ]),
    );
  }
  return value;
}

/** A JSON response from a camelCase value, in the API's snake_case. */
export const apiJson = (body: unknown, init: ResponseInit = {}) => json(snakeCase(body), init);
