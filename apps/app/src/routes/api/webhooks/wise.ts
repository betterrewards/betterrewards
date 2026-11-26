import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { handleProviderWebhook } from "~/server/payout-providers/service";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ServiceError } from "~/server/services/errors";

// Wise transfers#state-change webhook receiver: verify RSA-SHA256 signature, deduplicate, transition state.
export const Route = createFileRoute("/api/webhooks/wise")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.payoutWebhook, `wise:${ip}`);
        if (!limit.allowed) return tooManyRequests(limit);
        const rawBody = await request.text();
        try {
          const result = await handleProviderWebhook(
            { db: ctx.db, env: ctx.env, jobs: ctx.jobs },
            { provider: "wise", request, rawBody },
          );
          return Response.json(result, { status: 200 });
        } catch (error) {
          if (error instanceof ServiceError) {
            return Response.json(
              { error: error.message, code: error.code },
              { status: error.status },
            );
          }
          console.error("[webhook/wise] unhandled error", error);
          return Response.json({ error: "Webhook processing failed" }, { status: 500 });
        }
      },
    },
  },
});
