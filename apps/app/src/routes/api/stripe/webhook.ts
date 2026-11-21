import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ingestStripeWebhook } from "~/server/stripe/ingest";

// Stripe webhook endpoint for the owner's own account. Verify, record, enqueue, return 200.
export const Route = createFileRoute("/api/stripe/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP());
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.stripeWebhook, ip);
        if (!limit.allowed) return tooManyRequests(limit);
        return ingestStripeWebhook({
          request,
          stripe: ctx.webhookVerifier,
          webhookSecret: ctx.env.STRIPE_WEBHOOK_SECRET,
          db: ctx.db,
          jobs: ctx.jobs,
        });
      },
    },
  },
});
