import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { signAppleOfferForClick } from "~/server/billing/apple-process";
import { getContext } from "~/server/context";
import {
  clientIp,
  corsHeaders,
  errorResponse,
  json,
  readJson,
  tooManyRequests,
} from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";

const bodySchema = z.object({
  clickId: z.string().regex(/^clk_[0-9a-f]{32}$/),
  productId: z.string().trim().min(1).max(200),
  offerId: z.string().trim().min(1).max(128).optional(),
});

// Signs an Apple StoreKit 2 Promotional Offer for a referred iOS customer using the instance's
// In-App Purchase `.p8` key, bound to the click's deterministic `appAccountToken` UUID.
export const Route = createFileRoute("/api/track/apple-offer-signature")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => new Response(null, { status: 204, headers: corsHeaders(request) }),
      POST: async ({ request }) => {
        const cors = corsHeaders(request);
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.promotionCode, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) {
          return errorResponse(
            400,
            "invalid_request",
            "Expected { clickId, productId, offerId? }",
            {
              headers: cors,
            },
          );
        }

        const result = await signAppleOfferForClick(ctx.db, ctx.env, parsed.data);
        if (!result.ok) {
          return errorResponse(result.status, result.code, result.message, { headers: cors });
        }
        return json(result.signature, { headers: cors });
      },
    },
  },
});
