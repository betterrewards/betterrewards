import type { TrustProxy } from "./env";
import type { RateLimitResult } from "./rate-limit";

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  init: ResponseInit = {},
): Response {
  return json({ error: { code, message } }, { ...init, status });
}

export function tooManyRequests(result: Extract<RateLimitResult, { allowed: false }>): Response {
  return errorResponse(429, "rate_limited", "Too many requests", {
    headers: { "retry-after": String(result.retryAfterSeconds) },
  });
}

/**
 * Client IP for rate limiting and click de-duplication. X-Forwarded-For is only trusted when
 * TRUST_PROXY is set (the app runs behind the owner's own proxy, e.g. the bundled Caddy), and
 * CF-Connecting-IP only on Cloudflare, which sets it on every request and strips client copies.
 */
export function clientIp(request: Request, trustProxy: TrustProxy, socketIp?: string): string {
  if (trustProxy === "cloudflare") {
    return request.headers.get("cf-connecting-ip")?.trim() || socketIp || "unknown";
  }
  if (trustProxy === "vercel") {
    // Set by Vercel's edge from the connecting client; first entry is the client.
    const forwarded = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
    return forwarded || request.headers.get("x-real-ip")?.trim() || socketIp || "unknown";
  }
  if (trustProxy) {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
    const real = request.headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  return socketIp ?? "unknown";
}

/** The request Host without port, lowercased. */
export function requestHost(request: Request): string {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  return host.toLowerCase();
}

/** CORS for the public tracking endpoints called by the snippet on the SaaS site. */
export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  return origin
    ? {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "86400",
        vary: "origin",
      }
    : {};
}

export async function readJson(request: Request, maxBytes = 16_384): Promise<unknown> {
  const text = await request.text();
  if (text.length > maxBytes) throw new RangeError("Request body too large");
  return text ? JSON.parse(text) : {};
}
