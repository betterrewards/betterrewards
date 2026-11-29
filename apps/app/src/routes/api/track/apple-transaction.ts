import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { z } from "zod";
import { reportAppleTransaction } from "~/server/billing/apple-process";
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
  transactionId: z
    .string()
    .trim()
    .regex(/^\d{1,32}$/, "Expected a numeric Apple StoreKit transactionId"),
});

// Primary Apple StoreKit 2 attribution endpoint. Called by the iOS app (or owner backend) right
// after a purchase / renewal / refund transaction. BetterRewards verifies the transaction directly
// with Apple's App Store Server API (`Get Transaction Info`) and never trusts client-supplied data.
export const Route = createFileRoute("/api/track/apple-transaction")({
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
            "Expected { transactionId } with a numeric Apple transaction id",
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
            duplicate: result.duplicate,
            type: result.type,
            transactionId: result.transactionId,
            outcome: result.outcome,
          },
          { headers: cors },
        );
      },
    },
  },
});
