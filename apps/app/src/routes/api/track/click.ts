import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindAppAccount } from "~/server/billing/mobile-attribution";
import { constantTimeEqual } from "~/server/crypto";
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
import {
  installCheckClickId,
  installCheckCode,
  recordInstallCheck,
} from "~/server/services/install";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";

const bodySchema = z
  .object({
    code: z.string().min(1).max(64),
    url: z.string().max(2048).optional(),
    referrer: z.string().max(2048).optional(),
    /** Optional: bind your own app user UUID / account id right on link capture. */
    platform: z.enum(["ios", "android"]).optional(),
    externalAccountId: z.string().trim().min(1).max(128).optional(),
  })
  .refine(
    (data) => !data.externalAccountId || Boolean(data.platform),
    "platform is required when externalAccountId is provided",
  );

// Records a referral link click for conversion funnel analytics (Web snippet ?via=<code>,
// Universal Links / App Links, and Android Play Install Referrer) and returns the click id.
// For manual coupon/code redemption without counting a link click, use POST /api/track/attribution.
export const Route = createFileRoute("/api/track/click")({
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
          return errorResponse(400, "invalid_request", "Expected { code, url?, referrer? }", {
            headers: cors,
          });
        }
        // The owner's install check: proves the snippet runs, records no click. The test click
        // id lets the owner's next checkout prove that the click reaches Stripe too.
        if (
          constantTimeEqual(parsed.data.code.toLowerCase(), installCheckCode(ctx.env.AUTH_SECRET))
        ) {
          await recordInstallCheck(ctx.db, request.headers.get("origin"), new Date());
          const testClickId = installCheckClickId(ctx.env.AUTH_SECRET);
          const bound = Boolean(parsed.data.platform && parsed.data.externalAccountId);
          if (parsed.data.platform && parsed.data.externalAccountId) {
            await bindAppAccount(ctx.db, {
              platform: parsed.data.platform,
              externalAccountId: parsed.data.externalAccountId,
              clickId: testClickId,
              installCheckClickId: testClickId,
              now: new Date(),
            });
          }
          return json(
            { installCheck: true, clickId: testClickId, cookieDays: 1, bound },
            { headers: cors },
          );
        }
        const code = await findActiveCode(ctx.db, parsed.data.code);
        if (!code) return errorResponse(404, "unknown_code", "Unknown code", { headers: cors });

        const clickId = await recordClick(ctx.db, {
          code,
          source: "snippet",
          landingUrl: parsed.data.url,
          referrer: parsed.data.referrer,
          userAgent: request.headers.get("user-agent"),
          ip,
          authSecret: ctx.env.AUTH_SECRET,
        });
        const binding =
          parsed.data.platform && parsed.data.externalAccountId
            ? await bindAppAccount(ctx.db, {
                platform: parsed.data.platform,
                externalAccountId: parsed.data.externalAccountId,
                clickId,
                installCheckClickId: installCheckClickId(ctx.env.AUTH_SECRET),
                now: new Date(),
              })
            : null;
        const bound = binding?.ok === true && binding.bound;
        // The cookie lasts the program's attribution window; the server enforces it again when
        // the payment arrives, so a longer-lived cookie never credits a stale click.
        return json(
          {
            clickId,
            cookieDays: code.attributionWindowDays,
            attribution: code.attributionModel,
            bound,
          },
          { headers: cors },
        );
      },
    },
  },
});
