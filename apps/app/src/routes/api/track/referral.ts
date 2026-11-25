import { parseClickId } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "~/server/context";
import { clientIp, corsHeaders, json, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { referralForClick } from "~/server/tracking/clicks";

// For "Alice gave you 20% off" banners on the SaaS site: ?click=<clk_...> -> the partner's
// display name, the customer discount and the partner's promotion code. Public facts only.
export const Route = createFileRoute("/api/track/referral")({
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
        const referral = clickId ? await referralForClick(ctx.db, clickId) : null;
        return json(referral, { headers: cors });
      },
    },
  },
});
