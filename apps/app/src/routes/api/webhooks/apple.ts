import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { ingestAppleWebhook } from "~/server/billing/apple-process";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";

// Apple App Store Server Notifications V2 endpoint: verify JWS x5c chain, deduplicate, attribute & book ledger.
export const Route = createFileRoute("/api/webhooks/apple")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.billingWebhook, `apple:${ip}`);
        if (!limit.allowed) return tooManyRequests(limit);
        return ingestAppleWebhook({
          request,
          db: ctx.db,
          env: ctx.env,
          jobs: ctx.jobs,
        });
      },
    },
  },
});
