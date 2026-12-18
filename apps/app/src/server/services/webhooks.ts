import { createHmac } from "node:crypto";
import {
  createId,
  nextDeliveryDelaySeconds,
  type OutboundEventType,
  signWebhookPayload,
  WEBHOOK_SIGNATURE_HEADER,
} from "@betterrewards/core";
import { and, asc, eq, lte } from "drizzle-orm";
import type { Database, Executor } from "../db/index";
import { webhookDeliveries, webhookEndpoints } from "../db/schema/index";
import {
  assertSafeOutboundUrl,
  type DnsLookup,
  isNetworkFetch,
  isPublicHttpsUrl,
  outboundFetch,
  safeOutboundErrorMessage,
} from "../url-safety";
import { z } from "zod";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";

export const outboundEventTypeSchema = z.enum([
  "payout.confirmed",
  "instance.updated",
  "program.updated",
  "partner.updated",
] satisfies readonly OutboundEventType[]);

export const OUTBOUND_EVENT_TYPES: readonly OutboundEventType[] = outboundEventTypeSchema.options;

export const webhookEndpointInputSchema = z.object({
  /** Where it may point is checked on creation (assertWebhookUrl). */
  url: z.url({ protocol: /^https?$/ }),
  description: z.string().trim().max(200).nullable(),
  /** Empty: every event type, including ones added later. */
  eventTypes: z.array(outboundEventTypeSchema).max(20),
});

export type WebhookEndpointInput = z.output<typeof webhookEndpointInputSchema>;

/**
 * Where webhooks may go: public https only, unless the instance allows private addresses
 * (ALLOW_PRIVATE_WEBHOOK_URLS) for a service on its own network or a local test setup.
 */
export type WebhookUrlPolicy = { allowPrivate: boolean };

export function assertWebhookUrl(url: string, policy: WebhookUrlPolicy): void {
  if (policy.allowPrivate || isPublicHttpsUrl(url)) return;
  throw new ServiceError(
    "unsafe_url",
    "Must be a public HTTPS URL (localhost and private addresses are not allowed)",
    400,
  );
}

export async function createWebhookEndpoint(
  db: Database,
  input: WebhookEndpointInput,
  actor: { userId: string | null; tokenId?: string | null },
  policy: WebhookUrlPolicy,
): Promise<typeof webhookEndpoints.$inferSelect> {
  assertWebhookUrl(input.url, policy);
  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({
      id: createId("whe"),
      url: input.url,
      description: input.description,
      eventTypes: [...new Set(input.eventTypes)],
    })
    .returning();
  if (!endpoint) throw new Error("Webhook endpoint insert returned nothing");
  await recordAudit(db, {
    type: "webhook_endpoint.created",
    actorUserId: actor.userId,
    subjectType: "webhook_endpoint",
    subjectId: endpoint.id,
    ...(actor.tokenId !== undefined ? { data: { apiToken: actor.tokenId ?? "env" } } : {}),
  });
  return endpoint;
}

export async function deleteWebhookEndpoint(
  db: Database,
  id: string,
  actor: { userId: string | null; tokenId?: string | null },
): Promise<void> {
  const [deleted] = await db
    .delete(webhookEndpoints)
    .where(eq(webhookEndpoints.id, id))
    .returning({ id: webhookEndpoints.id });
  if (!deleted) throw notFound("Webhook endpoint");
  await recordAudit(db, {
    type: "webhook_endpoint.deleted",
    actorUserId: actor.userId,
    subjectType: "webhook_endpoint",
    subjectId: id,
    ...(actor.tokenId !== undefined ? { data: { apiToken: actor.tokenId ?? "env" } } : {}),
  });
}

/**
 * Per-endpoint signing secret, derived from AUTH_SECRET and the endpoint id. Nothing secret
 * is stored in the database; rotating AUTH_SECRET rotates every endpoint secret.
 */
export function endpointSecret(authSecret: string, endpointId: string): string {
  const digest = createHmac("sha256", authSecret)
    .update(`betterrewards:webhook-endpoint:${endpointId}`)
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
    lookup?: DnsLookup;
    /** ALLOW_PRIVATE_WEBHOOK_URLS: send to http and private addresses too. */
    allowPrivate?: boolean;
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
      await db
        .update(webhookDeliveries)
        .set({
          status: "succeeded",
          attempts,
          lastStatusCode: outcome.status,
          lastError: null,
          deliveredAt: input.now(),
        })
        .where(eq(webhookDeliveries.id, claimed.delivery.id));
      result.delivered++;
      continue;
    }
    const delay = nextDeliveryDelaySeconds(attempts);
    await db
      .update(webhookDeliveries)
      .set({
        status: delay === null ? "failed" : "pending",
        attempts,
        lastStatusCode: outcome.status,
        lastError: outcome.error,
        nextAttemptAt:
          delay === null ? input.now() : new Date(input.now().getTime() + delay * 1000),
      })
      .where(eq(webhookDeliveries.id, claimed.delivery.id));
    if (delay === null) result.failed++;
    else result.retried++;
  }
  return result;
}

export type TestWebhookResult = {
  deliveryId: string;
  ok: boolean;
  status: number | null;
  error: string | null;
};

/**
 * Sends a single signed `payout.confirmed` test payload immediately to one endpoint and records
 * the delivery attempt without scheduling background retries.
 */
export async function sendTestWebhook(
  db: Database,
  input: {
    endpointId: string;
    authSecret: string;
    fetch: typeof fetch;
    now: Date;
    timeoutMs?: number;
    lookup?: DnsLookup;
    allowPrivate?: boolean;
  },
): Promise<TestWebhookResult> {
  const [endpoint] = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, input.endpointId));
  if (!endpoint) throw notFound("Webhook endpoint");

  const eventId = createId("evt");
  const unixNow = Math.floor(input.now.getTime() / 1000);
  const payload = {
    id: eventId,
    type: "payout.confirmed",
    created: unixNow,
    test: true,
    data: {
      payout_id: "pay_test_000000000000",
      batch_id: "pbt_test_000000000000",
      partner_id: "ptr_test_000000000000",
      partner_external_id: null,
      currency: "usd",
      amount: 5000,
      reference: "TEST-WEBHOOK",
      paid_at: unixNow,
    },
  };
  const [delivery] = await db
    .insert(webhookDeliveries)
    .values({
      id: createId("whd"),
      endpointId: endpoint.id,
      eventId,
      eventType: "payout.confirmed",
      payload,
      nextAttemptAt: input.now,
    })
    .returning();
  if (!delivery) throw new Error("Webhook delivery insert returned nothing");

  const outcome = await attempt(endpoint, delivery, {
    authSecret: input.authSecret,
    now: () => input.now,
    fetch: input.fetch,
    timeoutMs: input.timeoutMs ?? 8_000,
    lookup: input.lookup,
    allowPrivate: input.allowPrivate,
  });
  await db
    .update(webhookDeliveries)
    .set({
      status: outcome.ok ? "succeeded" : "failed",
      attempts: 1,
      lastStatusCode: outcome.status,
      lastError: outcome.error,
      deliveredAt: outcome.ok ? input.now : null,
    })
    .where(eq(webhookDeliveries.id, delivery.id));

  return { deliveryId: delivery.id, ...outcome };
}

async function attempt(
  endpoint: typeof webhookEndpoints.$inferSelect,
  delivery: typeof webhookDeliveries.$inferSelect,
  input: {
    authSecret: string;
    now: () => Date;
    fetch: typeof fetch;
    timeoutMs?: number;
    lookup?: DnsLookup;
    allowPrivate?: boolean;
  },
): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const body = JSON.stringify(delivery.payload);
  const signature = await signWebhookPayload({
    secret: endpointSecret(input.authSecret, endpoint.id),
    body,
    timestamp: Math.floor(input.now().getTime() / 1000),
  });
  try {
    const network = isNetworkFetch(input.fetch);
    if (!input.allowPrivate) {
      await assertSafeOutboundUrl(endpoint.url, {
        allowHttp: false,
        resolveDns: network,
        lookup: input.lookup,
      });
    }
    // Real requests connect only to the addresses that pass the check (no DNS rebinding).
    const send = network && !input.allowPrivate ? outboundFetch : input.fetch;
    const response = await send(endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "betterrewards-webhooks",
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
      error: safeOutboundErrorMessage(error),
    };
  }
}
