import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { reportAppleTransaction } from "~/server/billing/apple-process";
import { reportGooglePlayPurchase } from "~/server/billing/google-play-process";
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

const iosSchema = z.object({
  platform: z.literal("ios"),
  transactionId: z
    .string()
    .trim()
    .regex(/^\d{1,32}$/, "Expected a numeric Apple StoreKit transactionId"),
});

const androidSchema = z.object({
  platform: z.literal("android"),
  purchaseToken: z.string().trim().min(1).max(512),
  productId: z.string().trim().min(1).max(128).optional(),
  purchaseKind: z.enum(["subscription", "one_time"]).optional(),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Unified mobile in-app purchase claim endpoint (iOS App Store + Android Google Play).
 *
 * BetterRewards never trusts client-supplied amounts, currencies, or statuses. Instead it verifies
 * the StoreKit 2 `transactionId` against Apple's App Store Server API or the Play Billing
 * `purchaseToken` against Google Play Developer API v3 (`subscriptionsv2.get` / `products.get` +
 * `orders.get`) and routes the verified result through the unified canonical billing engine.
 */
export const Route = createFileRoute("/api/track/mobile-purchase")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => new Response(null, { status: 204, headers: corsHeaders(request) }),
      POST: async ({ request }) => {
        const cors = corsHeaders(request);
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.click, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        const body = await readJson(request).catch(() => null);
        if (!isRecord(body) || typeof body.platform !== "string" || !body.platform.trim()) {
          return errorResponse(
            400,
            "invalid_request",
            'Expected { platform: "ios", transactionId } or { platform: "android", purchaseToken, productId?, purchaseKind? }',
            { headers: cors },
          );
        }

        const platform = body.platform.trim().toLowerCase();
        if (platform !== "ios" && platform !== "android") {
          return errorResponse(
            422,
            "unsupported_store",
            `Unsupported mobile store platform "${body.platform.trim()}". Expected "ios" or "android".`,
            { headers: cors },
          );
        }

        if (platform === "ios") {
          const parsed = iosSchema.safeParse({ ...body, platform });
          if (!parsed.success) {
            return errorResponse(
              400,
              "invalid_request",
              'Expected { platform: "ios", transactionId } with a numeric Apple transaction id',
              { headers: cors },
            );
          }

          const result = await reportAppleTransaction({
            transactionId: parsed.data.transactionId,
            db: ctx.db,
            env: ctx.env,
            jobs: ctx.jobs,
          });
          if (!result.ok) {
            return errorResponse(result.status, result.code, result.message, { headers: cors });
          }
          return json(
            {
              ok: true,
              platform: "ios",
              duplicate: result.duplicate,
              type: result.type,
              transactionId: result.transactionId,
              outcome: result.outcome,
            },
            { headers: cors },
          );
        }

        const parsed = androidSchema.safeParse({ ...body, platform });
        if (!parsed.success) {
          return errorResponse(
            400,
            "invalid_request",
            'Expected { platform: "android", purchaseToken, productId?, purchaseKind? }',
            { headers: cors },
          );
        }

        const result = await reportGooglePlayPurchase({
          purchaseToken: parsed.data.purchaseToken,
          productId: parsed.data.productId,
          purchaseKind: parsed.data.purchaseKind,
          db: ctx.db,
          env: ctx.env,
          jobs: ctx.jobs,
        });
        if (!result.ok) {
          return errorResponse(result.status, result.code, result.message, { headers: cors });
        }
        return json(
          {
            ok: true,
            platform: "android",
            duplicate: result.duplicate,
            type: result.type,
            orderId: result.orderId,
            outcome: result.outcome,
          },
          { headers: cors },
        );
      },
    },
  },
});
