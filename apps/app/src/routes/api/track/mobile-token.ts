import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindMobileAttributionToken } from "~/server/billing/apple-process";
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
  platform: z.enum(["ios", "android"]),
  externalAccountId: z.string().trim().min(1).max(128),
});

// Called by @betterrewards/expo (or native iOS/Android apps) when an app uses its own user UUID
// as StoreKit 2 `appAccountToken` or Google Play `obfuscatedAccountId` instead of the deterministic click UUID.
export const Route = createFileRoute("/api/track/mobile-token")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => new Response(null, { status: 204, headers: corsHeaders(request) }),
      POST: async ({ request }) => {
        const cors = corsHeaders(request);
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.click, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) {
          return errorResponse(
            400,
            "invalid_request",
            "Expected { clickId, platform: 'ios' | 'android', externalAccountId }",
            { headers: cors },
          );
        }

        const result = await bindMobileAttributionToken(ctx.db, parsed.data);
        if (!result.ok) {
          return errorResponse(404, "unknown_click", "Unknown click id", { headers: cors });
        }
        return json({ ok: true }, { headers: cors });
      },
    },
  },
});
