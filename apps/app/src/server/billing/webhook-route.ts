import { getRequestIP } from "@tanstack/react-start/server";
import type { BillingProvider } from "@betterrewards/protocol";
import { getContext } from "../context";
import { clientIp, errorResponse, tooManyRequests } from "../http";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { billingConnector } from "./connectors";

/** Shared HTTP handler for inbound billing provider webhooks. */
export async function handleBillingWebhookRequest(
  request: Request,
  provider: BillingProvider,
): Promise<Response> {
  const connector = billingConnector(provider);
  if (!connector.webhook) {
    return errorResponse(404, "webhook_unsupported", `Webhooks are not supported for ${provider}`);
  }
  const ctx = getContext();
  const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
  const key = connector.webhook.rateLimitKey ? `${connector.webhook.rateLimitKey}:${ip}` : ip;
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS[connector.webhook.rateLimit], key);
  if (!limit.allowed) return tooManyRequests(limit);
  return connector.webhook.ingest({
    request,
    db: ctx.db,
    env: ctx.env,
    jobs: ctx.jobs,
  });
}
