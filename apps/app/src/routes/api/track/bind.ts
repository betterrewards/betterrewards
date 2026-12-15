import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindAppAccount } from "~/server/billing/mobile-attribution";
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
import { installCheckClickId } from "~/server/services/install";

const bodySchema = z.object({
  attributionId: z
    .string()
    .trim()
    .regex(/^clk_[0-9a-f]{32}$/),
  platform: z.enum(["ios", "android"]),
  /** The app's own user id, as it passes it to StoreKit `appAccountToken` or Play `obfuscatedAccountId`. */
  externalAccountId: z.string().trim().min(1).max(128),
});

/**
 * Binds an attribution id the app already holds (from a link or an entered code) to the app's own
 * user id, e.g. once the user signs in after entering a code. Store notifications then attribute
 * the user's purchases from the `appAccountToken` / `obfuscatedAccountId` the app sets itself,
 * without the app reporting each purchase. An account keeps a newer click, and under first-click
 * attribution its first click for the window, unless the user entered a code.
 */
export const Route = createFileRoute("/api/track/bind")({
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
            'Expected { attributionId: "clk_...", platform: "ios" | "android", externalAccountId }',
            { headers: cors },
          );
        }

        const bound = await bindAppAccount(ctx.db, {
          platform: parsed.data.platform,
          externalAccountId: parsed.data.externalAccountId,
          clickId: parsed.data.attributionId,
          installCheckClickId: installCheckClickId(ctx.env.AUTH_SECRET),
          now: new Date(),
        });
        if (!bound.ok) {
          return errorResponse(404, "unknown_attribution", "Unknown attribution id", {
            headers: cors,
          });
        }
        // `bound: false`: the account keeps the click it is bound to (a newer one, or a first
        // click still in its window). Not an error: retrying would not change it.
        return json(
          { ok: true, attributionId: parsed.data.attributionId, bound: bound.bound },
          { headers: cors },
        );
      },
    },
  },
});
