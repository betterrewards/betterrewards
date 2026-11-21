import { createHmac } from "node:crypto";
import {
  createId,
  nextDeliveryDelaySeconds,
  type OutboundEventType,
  signWebhookPayload,
  WEBHOOK_SIGNATURE_HEADER,
} from "@better-rewards/core";
import { and, asc, eq, lte } from "drizzle-orm";
import type { Database, Executor } from "../db/index";
import { webhookDeliveries, webhookEndpoints } from "../db/schema/index";

export const OUTBOUND_EVENT_TYPES: readonly OutboundEventType[] = ["payout.confirmed"];

/**
 * Per-endpoint signing secret, derived from AUTH_SECRET and the endpoint id. Nothing secret
 * is stored in the database; rotating AUTH_SECRET rotates every endpoint secret.
 */
export function endpointSecret(authSecret: string, endpointId: string): string {
  const digest = createHmac("sha256", authSecret)
    .update(`better-rewards:webhook-endpoint:${endpointId}`)
    .digest("base64url");
  return `whsec_${digest}`;
}

/** Queues one delivery per enabled endpoint subscribed to the event type (empty list = all). */
export async function enqueueWebhookEvent(
  db: Executor,
  input: { type: OutboundEventType; data: Record<string, unknown>; now: Date },
): Promise<number> {
  const endpoints = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.enabled, true));
  const targets = endpoints.filter(
    (endpoint) => endpoint.eventTypes.length === 0 || endpoint.eventTypes.includes(input.type),
  );
  if (targets.length === 0) return 0;
  const eventId = createId("evt");
  const payload = {
    id: eventId,
    type: input.type,
    created: Math.floor(input.now.getTime() / 1000),
    data: input.data,
  };
  await db.insert(webhookDeliveries).values(
    targets.map((endpoint) => ({
      id: createId("whd"),
      endpointId: endpoint.id,
      eventId,
      eventType: input.type,
      payload,
      nextAttemptAt: input.now,
    })),
  );
  return targets.length;
}

export type DeliveryResult = { delivered: number; retried: number; failed: number };

export type DeliveryHooks = {
  /** Called once a delivery succeeds (e.g. the webhook payout adapter marks the payout paid). */
  onDelivered?: (delivery: typeof webhookDeliveries.$inferSelect) => Promise<void>;
  /** Called when a delivery gives up after the last attempt. */
  onFailed?: (delivery: typeof webhookDeliveries.$inferSelect) => Promise<void>;
};

/** How long a claimed delivery is hidden from other workers while it is being sent. */
const CLAIM_LEASE_MS = 2 * 60 * 1000;

/**
 * Sends due deliveries: POST JSON with `BetterRewards-Signature` and `Idempotency-Key`
 * headers. 2xx = delivered. Anything else retries with capped exponential backoff, then fails.
 * A delivery is claimed with SKIP LOCKED and a short lease (no row lock is held during the
 * HTTP call), so several workers never send the same delivery at the same time.
 */
export async function deliverDueWebhooks(
  db: Database,
  input: {
    authSecret: string;
    now: () => Date;
    fetch: typeof fetch;
    limit?: number;
    timeoutMs?: number;
    hooks?: DeliveryHooks;
  },
): Promise<DeliveryResult> {
  const result: DeliveryResult = { delivered: 0, retried: 0, failed: 0 };
  for (let i = 0; i < (input.limit ?? 50); i++) {
    const claimed = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ delivery: webhookDeliveries, endpoint: webhookEndpoints })
        .from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
        .where(
          and(
            eq(webhookDeliveries.status, "pending"),
            lte(webhookDeliveries.nextAttemptAt, input.now()),
          ),
        )
        .orderBy(asc(webhookDeliveries.nextAttemptAt))
        .limit(1)
        .for("update", { of: webhookDeliveries, skipLocked: true });
      if (!row) return null;
      await tx
        .update(webhookDeliveries)
        .set({ nextAttemptAt: new Date(input.now().getTime() + CLAIM_LEASE_MS) })
        .where(eq(webhookDeliveries.id, row.delivery.id));
      return row;
    });
    if (!claimed) break;

    const outcome = await attempt(claimed.endpoint, claimed.delivery, input);
    const attempts = claimed.delivery.attempts + 1;
    if (outcome.ok) {
      const [updated] = await db
        .update(webhookDeliveries)
        .set({
          status: "succeeded",
          attempts,
          lastStatusCode: outcome.status,
          lastError: null,
          deliveredAt: input.now(),
        })
        .where(eq(webhookDeliveries.id, claimed.delivery.id))
        .returning();
      result.delivered++;
      if (updated) await input.hooks?.onDelivered?.(updated);
      continue;
    }
    const delay = nextDeliveryDelaySeconds(attempts);
    const [updated] = await db
      .update(webhookDeliveries)
      .set({
        status: delay === null ? "failed" : "pending",
        attempts,
        lastStatusCode: outcome.status,
        lastError: outcome.error,
        nextAttemptAt:
          delay === null ? input.now() : new Date(input.now().getTime() + delay * 1000),
      })
      .where(eq(webhookDeliveries.id, claimed.delivery.id))
      .returning();
    if (delay === null) {
      result.failed++;
      if (updated) await input.hooks?.onFailed?.(updated);
    } else {
      result.retried++;
    }
  }
  return result;
}

async function attempt(
  endpoint: typeof webhookEndpoints.$inferSelect,
  delivery: typeof webhookDeliveries.$inferSelect,
  input: { authSecret: string; now: () => Date; fetch: typeof fetch; timeoutMs?: number },
): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const body = JSON.stringify(delivery.payload);
  const signature = await signWebhookPayload({
    secret: endpointSecret(input.authSecret, endpoint.id),
    body,
    timestamp: Math.floor(input.now().getTime() / 1000),
  });
  try {
    const response = await input.fetch(endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "better-rewards-webhooks",
        [WEBHOOK_SIGNATURE_HEADER]: signature,
        "idempotency-key": delivery.eventId,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
    });
    return response.ok
      ? { ok: true, status: response.status, error: null }
      : { ok: false, status: response.status, error: `HTTP ${response.status}` };
  } catch (error) {
    return {
      ok: false,
      status: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
