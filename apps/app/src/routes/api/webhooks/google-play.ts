import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { ingestGooglePlayWebhook } from "~/server/billing/providers/google-play/process";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";

// Google Play Real-Time Developer Notifications (RTDN via Cloud Pub/Sub Push).
export const Route = createFileRoute("/api/webhooks/google-play")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(
          ctx.db,
          RATE_LIMITS.billingWebhook,
          `google-play:${ip}`,
        );
        if (!limit.allowed) return tooManyRequests(limit);
        return ingestGooglePlayWebhook({
          request,
          db: ctx.db,
          env: ctx.env,
          jobs: ctx.jobs,
        });
      },
    },
  },
});
