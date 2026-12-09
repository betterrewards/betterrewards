import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { ingestRevenueCatWebhook } from "~/server/billing/providers/revenuecat/process";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";

// RevenueCat Webhooks (iOS App Store, Android Google Play, and Test Store).
export const Route = createFileRoute("/api/webhooks/revenuecat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(
          ctx.db,
          RATE_LIMITS.billingWebhook,
          `revenuecat:${ip}`,
        );
        if (!limit.allowed) return tooManyRequests(limit);
        return ingestRevenueCatWebhook({
          request,
          db: ctx.db,
          env: ctx.env,
          jobs: ctx.jobs,
        });
      },
    },
  },
});
