import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "./server/context";
import { onVercel, trackQueuedJobs } from "./server/runtime";
import { securityHeaderDefaults, withSecurityHeaders } from "./server/security-headers";
import { handleTrackingHost } from "./server/tracking/redirect";

// On Vercel there is no worker: jobs a request queued (a Stripe event, a notification email)
// are worked off right after the response, while the function stays alive for them (waitUntil).
// The cron schedule calling /api/cron/tick catches anything left. Cloudflare does the same in
// its Worker entry; Docker's worker container polls the queues.
const afterResponseJobs = createMiddleware().server(async ({ next }) => {
  if (!onVercel()) return next();
  const { result, queued } = await trackQueuedJobs(async () => next());
  if (queued.size > 0) {
    const [{ waitUntil }, { workAfterResponse }] = await Promise.all([
      import("@vercel/functions"),
      import("./server/jobs/serverless"),
    ]);
    waitUntil(workAfterResponse(queued));
  }
  return result;
});

// The app serves APP_URL and, when set, TRACKING_DOMAIN. Requests for the tracking host are
// answered here (short-link redirects) before routing.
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

// Public cross-origin endpoints (Stripe, the tracking snippet, network SSO form POST,
// bearer-authenticated cron) authenticate by signature/token or are anonymous by design;
// everything else must be same-origin.
const PUBLIC_PREFIXES = ["/api/stripe/", "/api/track/", "/api/network/sso", "/api/cron/"];

export const startInstance = createStart(() => ({
  requestMiddleware: [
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
