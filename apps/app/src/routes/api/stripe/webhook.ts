import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext, getStripe } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ingestStripeWebhook } from "~/server/billing/providers/stripe/ingest";

// Stripe webhook endpoint for the owner's own account. Verify, record, enqueue, return 200.
export const Route = createFileRoute("/api/stripe/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.stripeWebhook, ip);
        if (!limit.allowed) return tooManyRequests(limit);
        const { webhookVerifier, credentials } = await getStripe(ctx);
        return ingestStripeWebhook({
          request,
          stripe: webhookVerifier,
          webhookSecret: credentials.webhookSecret ?? undefined,
          db: ctx.db,
          jobs: ctx.jobs,
        });
      },
    },
  },
});
