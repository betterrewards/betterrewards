import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext } from "~/server/context";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ServiceError } from "~/server/services/errors";
import {
  getPartnerSummaryForNetwork,
  resolveNetworkConfig,
  verifyNetworkQueryRequest,
} from "~/server/services/network";

function jsonError(status: number, code: string, message: string): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "cache-control": "private, no-store" } },
  );
}

// RESTful real-time query endpoint called by betterrewards.network (signed with Network Ed25519 key).
// GET /api/network/v1/partners/:profileId/summary
export const Route = createFileRoute("/api/network/v1/partners/$profileId/summary")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.networkQuery, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        try {
          const config = await resolveNetworkConfig(ctx.db, ctx.env);
          await verifyNetworkQueryRequest(ctx.db, config, request);
          const summary = await getPartnerSummaryForNetwork(
            ctx.db,
            ctx.env,
            params.profileId,
            new Date(),
          );
          if (!summary) {
            return jsonError(404, "not_found", "Partner is not linked on this instance");
          }
          return Response.json(summary, {
            status: 200,
            headers: { "cache-control": "private, no-store" },
          });
        } catch (error) {
          if (error instanceof ServiceError) {
            return jsonError(error.status, error.code, error.message);
          }
          console.error("[network] partner summary query failed", error);
          return jsonError(500, "internal_error", "Internal server error");
        }
      },
    },
  },
});
