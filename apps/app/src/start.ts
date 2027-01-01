import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { getRequestIP } from "@tanstack/react-start/server";
import { getSessionCookie } from "better-auth/cookies";
import { getContext } from "./server/context";
import { warmPool } from "./server/db/index";
import { withRequestCache } from "./server/request-cache";
import { isServerless, onVercel, trackQueuedJobs, usesInlineJobs } from "./server/runtime";
import { securityHeaderDefaults, withSecurityHeaders } from "./server/security-headers";
import { handleTrackingHost } from "./server/tracking/redirect";

// Serverless deployments (and single-container Docker with JOBS_MODE=inline) set up their
// database themselves: the first request after a deploy applies pending migrations and creates
// the job queues. Skip /api/health so Docker's liveness probe never times out on a cold migrate.
const databaseReady = createMiddleware().server(async ({ request, next }) => {
  const { pathname } = new URL(request.url);
  if (usesInlineJobs() && pathname !== "/api/health" && pathname !== "/robots.txt") {
    const { ensureDatabaseReady } = await import("./server/db/setup");
    const { db, env } = getContext();
    await ensureDatabaseReady(db, env);
  }
  return next();
});

// Serverless pools are small and new per request (Cloudflare) or instance (Vercel), and the
// database is a network away: a signed-in page load fans out into parallel reads right after the
// session lookup, so its connections are opened together up front instead of one handshake after
// another. Anonymous requests (short links, the join page, webhooks) keep opening them on demand.
const warmDatabase = createMiddleware().server(async ({ request, next }) => {
  if (isServerless() && request.method === "GET" && getSessionCookie(request)) {
    warmPool(getContext().db);
  }
  return next();
});

// A page load's guards and loaders share what they read (server/request-cache.ts). API routes
// (webhooks, tracking, cron) read and write as they go, so they read afresh.
const requestCache = createMiddleware().server(({ request, next }) =>
  request.method === "GET" && !new URL(request.url).pathname.startsWith("/api/")
    ? withRequestCache(() => next())
    : next(),
);

// Without a polling worker (Vercel, or Docker with JOBS_MODE=inline): jobs a request queued
// (a Stripe event, a notification email) are worked off right after the response. On Vercel,
// waitUntil keeps the function alive and a Vercel Schedule calls /api/cron/tick; in Docker
// inline mode, an in-process hourly timer runs scheduled jobs with zero idle DB polling.
// Cloudflare handles this in its own Worker entry (server/cloudflare.ts).
const afterResponseJobs = createMiddleware().server(async ({ next }) => {
  if (onVercel()) {
    const { result, queued } = await trackQueuedJobs(async () => next());
    if (queued.size > 0) {
      const [{ waitUntil }, { workAfterResponse }] = await Promise.all([
        import("@vercel/functions"),
        import("./server/jobs/serverless"),
      ]);
      waitUntil(workAfterResponse(queued));
    }
    return result;
  }
  if (!isServerless() && usesInlineJobs()) {
    const { ensureInlineTickScheduler, workAfterResponse } =
      await import("./server/jobs/serverless");
    ensureInlineTickScheduler();
    const { result, queued } = await trackQueuedJobs(async () => next());
    if (queued.size > 0) void workAfterResponse(queued);
    return result;
  }
  return next();
});

// The app serves APP_URL and, when there is one, the short-link domain
// (services/tracking-domain.ts). Requests for that host are answered here, before routing.
const trackingHost = createMiddleware().server(async ({ request, next }) => {
  const response = await handleTrackingHost(request, getContext(), getRequestIP());
  return response ?? next();
});

// Default security headers applied to every response unless a route sets stricter ones
// (e.g. proof downloads and printable statements set their own Content-Security-Policy).
const securityHeaders = createMiddleware().server(async ({ next }) => {
  const result = await next();
  return {
    ...result,
    response: withSecurityHeaders(
      result.response,
      securityHeaderDefaults(getContext().env.APP_URL),
    ),
  };
});

// Public cross-origin endpoints (billing webhooks for every registered billing provider,
// the tracking snippet, the bearer-authenticated cron and Admin API) authenticate by
// signature/token or are anonymous by design; everything else must be same-origin. So does
// stopping the start emails: mail apps post to the signed link themselves.
const PUBLIC_PREFIXES = ["/api/webhooks/", "/api/track/", "/api/cron/", "/api/v1/", "/emails/stop"];

export const startInstance = createStart(() => ({
  requestMiddleware: [
    databaseReady,
    warmDatabase,
    requestCache,
    securityHeaders,
    afterResponseJobs,
    trackingHost,
    createCsrfMiddleware({
      filter: ({ request }) =>
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        request.method !== "OPTIONS" &&
        !PUBLIC_PREFIXES.some((prefix) => new URL(request.url).pathname.startsWith(prefix)),
    }),
  ],
}));
