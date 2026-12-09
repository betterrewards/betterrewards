import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { reportAppleConversion } from "~/server/billing/providers/apple-iap/process";
import { reportGooglePlayConversion } from "~/server/billing/providers/google-play/process";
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

const optionalAttributionFields = {
  /** Optional click/attribution id (`clk_...`) paired with `externalAccountId` when the store token field holds your app's own user id. */
  attributionId: z
    .string()
    .trim()
    .regex(/^clk_[0-9a-f]{32}$/)
    .optional(),
  /** Optional app-managed user UUID / account id passed into StoreKit `appAccountToken` or Play `obfuscatedAccountId`; verified against the official store response. */
  externalAccountId: z.string().trim().min(1).max(128).optional(),
};

const iosSchema = z.object({
  platform: z.literal("ios"),
  transactionId: z
    .string()
    .trim()
    .regex(/^\d{1,32}$/, "Expected a numeric Apple StoreKit transactionId"),
  ...optionalAttributionFields,
});

const androidSchema = z.object({
  platform: z.literal("android"),
  purchaseToken: z.string().trim().min(1).max(512),
  productId: z.string().trim().min(1).max(128).optional(),
  purchaseKind: z.enum(["subscription", "one_time"]).optional(),
  ...optionalAttributionFields,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Unified mobile in-app conversion endpoint (iOS App Store + Android Google Play).
 *
 * BetterRewards never trusts client-supplied amounts, currencies, or statuses. Instead it verifies
 * the StoreKit 2 `transactionId` against Apple's App Store Server API or the Play Billing
 * `purchaseToken` against Google Play Developer API v3 (`subscriptionsv2.get` / `products.get` +
 * `orders.get`) and routes the verified result through the unified canonical billing engine.
 *
 * If the app already uses StoreKit `appAccountToken` or Play `obfuscatedAccountId` for its own
 * user ID, pass `{ attributionId, externalAccountId }` alongside the purchase — BetterRewards
 * verifies `externalAccountId` matches the store-signed value and pre-dates the purchase before
 * binding and attributing.
 */
export const Route = createFileRoute("/api/track/conversion")({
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
            'Expected { platform: "ios", transactionId, attributionId?, externalAccountId? } or { platform: "android", purchaseToken, productId?, purchaseKind?, attributionId?, externalAccountId? }',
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
              'Expected { platform: "ios", transactionId, attributionId?, externalAccountId? }',
              { headers: cors },
            );
          }

          const result = await reportAppleConversion({
            transactionId: parsed.data.transactionId,
            attributionId: parsed.data.attributionId,
            externalAccountId: parsed.data.externalAccountId,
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
            'Expected { platform: "android", purchaseToken, productId?, purchaseKind?, attributionId?, externalAccountId? }',
            { headers: cors },
          );
        }

        const result = await reportGooglePlayConversion({
          purchaseToken: parsed.data.purchaseToken,
          productId: parsed.data.productId,
          purchaseKind: parsed.data.purchaseKind,
          attributionId: parsed.data.attributionId,
          externalAccountId: parsed.data.externalAccountId,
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
