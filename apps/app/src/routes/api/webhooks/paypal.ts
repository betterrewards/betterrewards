import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { handleProviderWebhook } from "~/server/payout-providers/service";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ServiceError } from "~/server/services/errors";

// PayPal Payouts webhook receiver: verify signature via PayPal API, deduplicate, transition state.
export const Route = createFileRoute("/api/webhooks/paypal")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.payoutWebhook, `paypal:${ip}`);
        if (!limit.allowed) return tooManyRequests(limit);
        const rawBody = await request.text();
        try {
          const result = await handleProviderWebhook(
            { db: ctx.db, env: ctx.env, jobs: ctx.jobs },
            { provider: "paypal", request, rawBody },
          );
          return Response.json(result, { status: 200 });
        } catch (error) {
          if (error instanceof ServiceError) {
            return Response.json(
              { error: error.message, code: error.code },
              { status: error.status },
            );
          }
          console.error("[webhook/paypal] unhandled error", error);
          return Response.json({ error: "Webhook processing failed" }, { status: 500 });
        }
      },
    },
  },
});
