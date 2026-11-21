import { clientIp, requestHost, tooManyRequests } from "../http";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import type { AppContext } from "../context";
import { findActiveCode, recordClick, redirectTarget } from "./clicks";

function notFoundPage(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not found</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;background:#f4f4f5;color:#18181b"><div style="max-width:420px;padding:24px"><h1 style="font-size:20px;margin:0 0 8px">Link not found</h1><p style="margin:0;color:#52525b">This referral link does not exist or is no longer active.</p></div></body></html>`;
  return new Response(html, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Short links on TRACKING_DOMAIN: GET /<code> records a click and 302s to the program's
 * destination with ?via=<code>&br_click=<id>, which the snippet turns into the cookie.
 * Returns null for requests that are not for the tracking host.
 */
export async function handleTrackingHost(
  request: Request,
  ctx: AppContext,
  socketIp: string | undefined,
): Promise<Response | null> {
  const trackingDomain = ctx.env.TRACKING_DOMAIN;
  if (!trackingDomain || requestHost(request) !== trackingDomain) return null;

  const url = new URL(request.url);
  if (url.pathname === "/api/health") return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 1 || !segments[0]) {
    return segments.length === 0 ? Response.redirect(ctx.env.APP_URL, 302) : notFoundPage();
  }

  const ip = clientIp(request, ctx.env.TRUST_PROXY, socketIp);
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.redirect, ip);
  if (!limit.allowed) return tooManyRequests(limit);

  const code = await findActiveCode(ctx.db, decodeURIComponent(segments[0]));
  if (!code) return notFoundPage();

  const clickId = await recordClick(ctx.db, {
    code,
    source: "short_link",
    landingUrl: code.destinationUrl,
    referrer: request.headers.get("referer"),
    userAgent: request.headers.get("user-agent"),
    ip,
    authSecret: ctx.env.AUTH_SECRET,
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: redirectTarget(code.destinationUrl, code.code, clickId),
      "cache-control": "no-store",
      "referrer-policy": "no-referrer-when-downgrade",
    },
  });
}
