import { getRequestIP } from "@tanstack/react-start/server";
import type { ApiPayoutProvider } from "../../lib/payout-channels";
import { getContext } from "../context";
import { clientIp, tooManyRequests } from "../http";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { ServiceError } from "../services/errors";
import { handleProviderWebhook } from "./service";

/** Shared HTTP handler for inbound payout provider webhooks (PayPal, Wise, …). */
export async function handlePayoutWebhookRequest(
  request: Request,
  provider: ApiPayoutProvider,
): Promise<Response> {
  const ctx = getContext();
  const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.payoutWebhook, `${provider}:${ip}`);
  if (!limit.allowed) return tooManyRequests(limit);
  const rawBody = await request.text();
  try {
    const result = await handleProviderWebhook(
      { db: ctx.db, env: ctx.env, jobs: ctx.jobs },
      { provider, request, rawBody },
    );
    return Response.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof ServiceError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error(`[webhook/${provider}] unhandled error`, error);
    return Response.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
