import { clickIdToAppAccountToken } from "@betterrewards/apple-iap";
import { parseClickId } from "@betterrewards/core";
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
import { constantTimeEqual } from "~/server/crypto";
import { installCheckClickId, installCheckCode } from "~/server/services/install";
import { findActiveCode, recordCodeAttribution, referralForClick } from "~/server/tracking/clicks";

const bodySchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    /** Optional: bind your own app user UUID / account ID in the same roundtrip. */
    platform: z.enum(["ios", "android"]).optional(),
    externalAccountId: z.string().trim().min(1).max(128).optional(),
  })
  .refine(
    (data) => !data.externalAccountId || Boolean(data.platform),
    "platform is required when externalAccountId is provided",
  );

/**
 * Attribution resource:
 * - `GET /api/track/attribution?id=<clk_...>` returns public partner, discount, Stripe promotion
 *   code, and mobile offer metadata for an active attribution/click id (for banners & paywalls).
 * - `POST /api/track/attribution` exchanges a manually entered referral or coupon code for a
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
        const referral = attributionId ? await referralForClick(ctx.db, attributionId) : null;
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
          return errorResponse(
            400,
            "invalid_request",
            "Expected { code, platform?, externalAccountId? } (platform is required when externalAccountId is set)",
            { headers: cors },
          );
        }

        const testClickId = installCheckClickId(ctx.env.AUTH_SECRET);
        const binding =
          parsed.data.platform && parsed.data.externalAccountId
            ? { platform: parsed.data.platform, externalAccountId: parsed.data.externalAccountId }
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
            await bindAppAccount(ctx.db, {
              ...binding,
              clickId,
              installCheckClickId: testClickId,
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

        const code = await findActiveCode(ctx.db, parsed.data.code);
        if (!code) return errorResponse(404, "unknown_code", "Unknown code", { headers: cors });

        const attributionId = await recordCodeAttribution(ctx.db, {
          code,
          ip,
          authSecret: ctx.env.AUTH_SECRET,
        });

        const bindResult = binding
          ? await bindAppAccount(ctx.db, {
              ...binding,
              clickId: attributionId,
              installCheckClickId: testClickId,
              now: new Date(),
            })
          : null;

        const referral = await referralForClick(ctx.db, attributionId);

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
