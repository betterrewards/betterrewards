import { clientIp, requestHost, tooManyRequests } from "../http";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import type { AppContext } from "../context";
import {
  closedProgramForCode,
  findActiveCode,
  normalizeChannel,
  recordClick,
  redirectTarget,
} from "./clicks";

function notFoundPage(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not found</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;background:#f4f4f5;color:#18181b"><div style="max-width:420px;padding:24px"><h1 style="font-size:20px;margin:0 0 8px">Link not found</h1><p style="margin:0;color:#52525b">This referral link does not exist or is no longer active.</p></div></body></html>`;
  return new Response(html, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** A neutral page for a link whose program has ended; no click is recorded. */
export function programEndedPage(programName: string): Response {
  const name = escapeHtml(programName);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Program ended</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fcebd2;color:#17183b;font-family:system-ui,sans-serif;padding:24px"><main style="max-width:420px;text-align:center"><h1 style="font-size:24px;margin:0 0 8px">This program has ended</h1><p style="margin:0;color:#4a4b6a;line-height:1.5">The ${name} partner program is no longer running, so this link does not lead anywhere.</p></main></body></html>`;
  return new Response(html, {
    status: 410,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Short links on TRACKING_DOMAIN: GET /<code> records a click and 302s to the program's
 * destination with ?via=<code>&betterrewards_referral=<id>, which the snippet turns into the cookie.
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
    // The bare short-link domain leads to the app, unless the app's address is not known yet.
    const app = new URL(ctx.env.APP_URL);
    return segments.length === 0 && app.hostname !== trackingDomain
      ? Response.redirect(app.origin, 302)
      : notFoundPage();
  }

  const ip = clientIp(request, ctx.env.TRUST_PROXY, socketIp, ctx.env.TRUST_PROXY_HOPS);
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.redirect, ip);
  if (!limit.allowed) return tooManyRequests(limit);

  let rawCode: string;
  try {
    rawCode = decodeURIComponent(segments[0]);
  } catch {
    return notFoundPage();
  }
  const code = await findActiveCode(ctx.db, rawCode);
  if (!code) {
    const ended = await closedProgramForCode(ctx.db, rawCode);
    return ended ? programEndedPage(ended) : notFoundPage();
  }

  const clickId = await recordClick(ctx.db, {
    code,
    source: "short_link",
    landingUrl: code.destinationUrl,
    channel: normalizeChannel(url.searchParams.get("br_ch")),
    referrer: request.headers.get("referer"),
    userAgent: request.headers.get("user-agent"),
    ip,
    authSecret: ctx.env.AUTH_SECRET,
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: redirectTarget(code, clickId),
      "cache-control": "no-store",
      "referrer-policy": "no-referrer-when-downgrade",
    },
  });
}
