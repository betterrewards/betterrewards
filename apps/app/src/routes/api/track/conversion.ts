import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { billingConnectorForConversion } from "~/server/billing/connectors";
import { getContext } from "~/server/context";
import { clientIp, corsHeaders, errorResponse, readJson, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Unified mobile in-app conversion endpoint (dispatched via registered `BillingConnector`s).
 *
 * BetterRewards never trusts client-supplied amounts, currencies, or statuses. Instead each
 * connector verifies the platform receipt/token against the store's official API and routes the
 * verified result through the canonical billing engine.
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
        const connector =
          platform === "ios" || platform === "android"
            ? billingConnectorForConversion(platform)
            : undefined;
        if (!connector?.conversion) {
          return errorResponse(
            422,
            "unsupported_store",
            `Unsupported mobile store platform "${body.platform.trim()}". Expected "ios" or "android".`,
            { headers: cors },
          );
        }

        return connector.conversion.report({
          body,
          db: ctx.db,
          env: ctx.env,
          jobs: ctx.jobs,
          cors,
        });
      },
    },
  },
});
