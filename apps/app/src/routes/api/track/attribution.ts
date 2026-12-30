import { clickIdToAppAccountToken } from "@betterrewards/app-store";
import { parseClickId } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { identifyAccount } from "~/server/billing/mobile-attribution";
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
import { constantTimeEqual } from "~/server/crypto";
import { installCheckClickId, installCheckCode } from "~/server/services/install";
import { readLiveTrackingDomain } from "~/server/services/tracking-domain";
import {
  enteredCode,
  findActiveCode,
  recordCodeAttribution,
  referralForClick,
} from "~/server/tracking/clicks";

const bodySchema = z.object({
  /** The code, or the partner's link: what the app's code field received. */
  code: z.string().trim().min(1).max(2048),
  /** Optional: identify your own user id in the same roundtrip. */
  platform: z.enum(["ios", "android", "web"]).optional(),
  userId: z.string().trim().min(1).max(128).optional(),
});

/**
 * Attribution resource:
 * - `GET /api/track/attribution?id=<clk_...>` returns public partner, discount, Stripe promotion
 *   code, and mobile offer metadata for an active attribution/click id (for banners & paywalls).
 * - `POST /api/track/attribution` exchanges an entered referral code, or a pasted partner link, for a
 *   server-issued attribution token (`source: "code"`, excluded from link click funnel metrics).
 */
export const Route = createFileRoute("/api/track/attribution")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => new Response(null, { status: 204, headers: corsHeaders(request) }),
      GET: async ({ request }) => {
        const cors = corsHeaders(request);
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.promotionCode, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        const params = new URL(request.url).searchParams;
        const attributionId = parseClickId(params.get("id") ?? params.get("click"));
        const referral = attributionId ? await referralForClick(ctx, attributionId) : null;
        return json(referral, { headers: cors });
      },
      POST: async ({ request }) => {
        const cors = corsHeaders(request);
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.click, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) {
          return errorResponse(400, "invalid_request", "Expected { code, platform?, userId? }", {
            headers: cors,
          });
        }

        const testClickId = installCheckClickId(ctx.env.AUTH_SECRET);
        const binding = parsed.data.userId
          ? {
              platform: parsed.data.platform ?? ("web" as const),
              externalAccountId: parsed.data.userId,
            }
          : null;

        // The owner's mobile install check: the test code from the setup wizard, typed into the
        // app's paywall. It records no click; a Sandbox purchase carrying its click id (or, in an
        // app that passes its own user id to the store, bought by the account bound here) proves
        // the whole path (app → store → webhook) without crediting anyone.
        if (
          constantTimeEqual(
            parsed.data.code.trim().toLowerCase(),
            installCheckCode(ctx.env.AUTH_SECRET),
          )
        ) {
          const clickId = testClickId;
          if (binding) {
            await identifyAccount(ctx.db, {
              ...binding,
              clickId,
              env: ctx.env,
              now: new Date(),
            });
          }
          return json(
            {
              installCheck: true,
              bound: Boolean(binding),
              attributionId: clickId,
              clickId,
              appAccountToken: clickIdToAppAccountToken(clickId),
              obfuscatedAccountId: clickId,
              expiresInDays: 1,
              attribution: "last_click",
              referral: null,
            },
            { headers: cors },
          );
        }

        const entry = parsed.data.code;
        const linkDomain = entry.includes("/")
          ? await readLiveTrackingDomain(ctx.db, ctx.env)
          : null;
        const code = await findActiveCode(ctx.db, enteredCode(entry, linkDomain));
        if (!code) return errorResponse(404, "unknown_code", "Unknown code", { headers: cors });

        const attributionId = await recordCodeAttribution(ctx.db, {
          code,
        });

        const bindResult = binding
          ? await identifyAccount(ctx.db, {
              ...binding,
              clickId: attributionId,
              env: ctx.env,
              now: new Date(),
            })
          : null;

        const referral = await referralForClick(ctx, attributionId);

        return json(
          {
            attributionId,
            clickId: attributionId,
            appAccountToken: clickIdToAppAccountToken(attributionId),
            obfuscatedAccountId: attributionId,
            expiresInDays: code.attributionWindowDays,
            attribution: code.attributionModel,
            referral,
            bound: bindResult?.ok === true && bindResult.bound,
          },
          { headers: cors },
        );
      },
    },
  },
});
