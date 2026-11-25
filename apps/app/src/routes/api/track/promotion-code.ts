import { parseClickId } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "~/server/context";
import { clientIp, corsHeaders, json, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { promotionCodeForClick } from "~/server/tracking/clicks";

// Lets checkout pre-apply the referring partner's discount: ?click=<clk_...> -> { code, id }.
export const Route = createFileRoute("/api/track/promotion-code")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => new Response(null, { status: 204, headers: corsHeaders(request) }),
      GET: async ({ request }) => {
        const cors = corsHeaders(request);
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.promotionCode, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        const clickId = parseClickId(new URL(request.url).searchParams.get("click"));
        const promo = clickId ? await promotionCodeForClick(ctx.db, clickId) : null;
        return json(promo, { headers: cors });
      },
    },
  },
});
