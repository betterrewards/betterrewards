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
 *
 * When TRUST_PROXY=true, reads from the right (`proxyHops` from the end, default 1) so
 * client-spoofed leftmost entries cannot bypass per-IP rate limits behind appending proxies.
 */
export function clientIp(
  request: Request,
  trustProxy: TrustProxy,
  socketIp?: string,
  proxyHops = 1,
): string {
  if (trustProxy === "cloudflare") {
    return request.headers.get("cf-connecting-ip")?.trim() || socketIp || "unknown";
  }
  if (trustProxy === "vercel") {
    // Set by Vercel's edge from the connecting client; first entry is the client.
    const forwarded = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
    return forwarded || request.headers.get("x-real-ip")?.trim() || socketIp || "unknown";
  }
  if (trustProxy) {
    const entries = (request.headers.get("x-forwarded-for") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (entries.length > 0) {
      const hops = Math.max(1, Math.floor(proxyHops));
      const index = Math.max(0, entries.length - hops);
      const selected = entries[index];
      if (selected) return selected;
    }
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

export class BodyTooLargeError extends RangeError {
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`);
    this.name = "BodyTooLargeError";
  }
}

/** Reads a Request body up to `maxBytes`, aborting early if Content-Length or streamed bytes exceed it. */
export async function readBodyBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) throw new BodyTooLargeError(maxBytes);
  }
  if (!request.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function readBodyText(request: Request, maxBytes: number): Promise<string> {
  const bytes = await readBodyBytes(request, maxBytes);
  return new TextDecoder().decode(bytes);
}

export async function readJson(request: Request, maxBytes = 16_384): Promise<unknown> {
  const text = await readBodyText(request, maxBytes);
  return text ? JSON.parse(text) : {};
}
