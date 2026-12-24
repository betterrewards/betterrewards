import { createHmac } from "node:crypto";
import {
  CHAT_EVENT_TYPES,
  createId,
  isChatEventType,
  nextDeliveryDelaySeconds,
  type OutboundEventDataMap,
  type OutboundEventType,
  signWebhookPayload,
  WEBHOOK_SIGNATURE_HEADER,
} from "@betterrewards/core";
import { and, asc, eq, lt, lte, ne } from "drizzle-orm";
import { sealSecret, type SecretList, unsealSecret } from "../crypto";
import type { Database, Executor } from "../db/index";
import {
  partners,
  programs,
  WEBHOOK_ENDPOINT_KINDS,
  webhookDeliveries,
  webhookEndpoints,
} from "../db/schema/index";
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
import { asRecord, chatRequestBody, renderChatMessage, type ChatKind } from "./chat-messages";
import { notFound, ServiceError } from "./errors";
import { instanceLocale } from "./notifications";

export const outboundEventTypeSchema = z.enum([
  "commission.created",
  "commission.reversed",
  "partner.applied",
  "partner.flagged",
  "payout.confirmed",
  "instance.updated",
  "program.updated",
  "partner.updated",
] satisfies readonly OutboundEventType[]);

export const OUTBOUND_EVENT_TYPES: readonly OutboundEventType[] = outboundEventTypeSchema.options;

/** The events a chat destination may subscribe to (see core's `CHAT_EVENT_TYPES`). */
export const CHAT_OUTBOUND_EVENT_TYPES: readonly OutboundEventType[] = CHAT_EVENT_TYPES;

export const webhookEndpointKindSchema = z.enum(WEBHOOK_ENDPOINT_KINDS);

export const webhookEndpointInputSchema = z.object({
  /** Where it may point is checked on creation (assertWebhookUrl / validateChatWebhookUrl). */
  url: z.url({ protocol: /^https?$/ }),
  description: z.string().trim().max(200).nullable(),
  /** Empty: every event this kind can receive, including ones added later. */
  eventTypes: z.array(outboundEventTypeSchema).max(20),
  kind: webhookEndpointKindSchema.default("webhook"),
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

// ---------------------------------------------------------------------------------------------
// Chat destinations (Slack / Discord incoming webhooks)

const DISCORD_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "ptb.discord.com",
  "canary.discord.com",
  "ptb.discordapp.com",
  "canary.discordapp.com",
]);

/**
 * A chat webhook URL, checked on the parsed URL: exact host, https, no credentials, no port,
 * no query. The URL itself is a credential, so errors never echo it back.
 */
export function validateChatWebhookUrl(value: string, kind: ChatKind): URL {
  const fail = () => {
    throw new ServiceError(
      "invalid_chat_url",
      kind === "slack"
        ? "Enter a Slack incoming webhook URL (https://hooks.slack.com/services/…)"
        : "Enter a Discord webhook URL (https://discord.com/api/webhooks/…)",
      400,
    );
  };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail();
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  ) {
    return fail();
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (kind === "slack") {
    if (url.hostname !== "hooks.slack.com") return fail();
    if (segments[0] !== "services" || segments.length < 4) return fail();
  } else {
    if (!DISCORD_HOSTS.has(url.hostname)) return fail();
    if (segments[0] !== "api" || segments[1] !== "webhooks" || segments.length !== 4) {
      return fail();
    }
  }
  return url;
}

/** The only form of a chat URL stored in the plain `url` column: host and shape, never the secret. */
export function maskChatWebhookUrl(url: URL, kind: ChatKind): string {
  return `${url.origin}${kind === "slack" ? "/services" : "/api/webhooks"}/•••`;
}

const CHAT_URL_PURPOSE = "betterrewards:chat-webhook-url";

/** Seals a chat URL (itself a credential) under the current secret. */
export function encryptChatWebhookUrl(authSecret: string, url: string): string {
  return sealSecret(authSecret, CHAT_URL_PURPOSE, url);
}

/** Opens a sealed chat URL; `PREVIOUS_AUTH_SECRET` still works during a rotation. */
export function decryptChatWebhookUrl(secrets: SecretList, value: string): string | null {
  return unsealSecret(secrets, CHAT_URL_PURPOSE, value);
}

export async function createWebhookEndpoint(
  db: Database,
  input: WebhookEndpointInput,
  actor: { userId: string | null; tokenId?: string | null },
  policy: WebhookUrlPolicy,
  /** Seals a chat URL; required for `slack`/`discord`, unused for `webhook`. */
  authSecret?: string,
): Promise<typeof webhookEndpoints.$inferSelect> {
  const kind = input.kind ?? "webhook";
  const eventTypes = [...new Set(input.eventTypes)];
  let url = input.url;
  let urlEncrypted: string | null = null;
  if (kind === "webhook") {
    assertWebhookUrl(input.url, policy);
  } else {
    if (eventTypes.some((type) => !isChatEventType(type))) {
      throw new ServiceError(
        "invalid_event_types",
        "Chat destinations can only receive sale and payout events",
        400,
      );
    }
    if (!authSecret) {
      throw new ServiceError("not_configured", "Chat destinations are not configured", 500);
    }
    const parsed = validateChatWebhookUrl(input.url, kind);
    url = maskChatWebhookUrl(parsed, kind);
    urlEncrypted = encryptChatWebhookUrl(authSecret, parsed.toString());
  }
  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({
      id: createId("whe"),
      kind,
      url,
      urlEncrypted,
      description: input.description,
      eventTypes,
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

/** One enqueue call, with the `data` shape checked against its event type. */
export type EnqueueWebhookEventInput = {
  [E in OutboundEventType]: { type: E; data: OutboundEventDataMap[E]; now: Date };
}[OutboundEventType];

const endpointMatches = (
  endpoint: typeof webhookEndpoints.$inferSelect,
  type: OutboundEventType,
): boolean => {
  if (endpoint.eventTypes.includes(type)) return true;
  if (endpoint.eventTypes.length > 0) return false;
  // Empty list: every event for webhooks, every chat event for chat destinations.
  return endpoint.kind === "webhook" || isChatEventType(type);
};

/** Queues one delivery per enabled endpoint subscribed to the event type (empty list = all). */
export async function enqueueWebhookEvent(
  db: Executor,
  input: EnqueueWebhookEventInput,
): Promise<number> {
  return enqueueWebhookEvents(db, [input]);
}

/**
 * The same for many events at once (a partner import queues one `partner.updated` per partner):
 * the endpoints are read once and every delivery is inserted in batches, instead of one query
 * per partner. Each event keeps its own id, as if enqueued on its own. Returns deliveries queued.
 */
export async function enqueueWebhookEvents(
  db: Executor,
  inputs: readonly EnqueueWebhookEventInput[],
  /** Leaves chat channels out, for a caller that sends them a summary instead. */
  options: { webhooksOnly?: boolean } = {},
): Promise<number> {
  if (inputs.length === 0) return 0;
  // Locked against deletion until the caller commits: an endpoint deleted between this read and
  // the insert below would fail the foreign key and roll back the sale it announces.
  const endpoints = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.enabled, true))
    .for("key share");
  const deliveries: (typeof webhookDeliveries.$inferInsert)[][] = [[]];
  let queued = 0;
  for (const input of inputs) {
    const targets = endpoints.filter(
      (endpoint) =>
        endpointMatches(endpoint, input.type) &&
        !(options.webhooksOnly && endpoint.kind !== "webhook"),
    );
    if (targets.length === 0) continue;
    const eventId = createId("evt");
    const payload = {
      id: eventId,
      type: input.type,
      created: Math.floor(input.now.getTime() / 1000),
      data: input.data,
    };
    for (const endpoint of targets) {
      deliveries[deliveries.length - 1]?.push({
        id: createId("whd"),
        endpointId: endpoint.id,
        eventId,
        eventType: input.type,
        payload,
        nextAttemptAt: input.now,
      });
      queued++;
      if ((deliveries[deliveries.length - 1]?.length ?? 0) >= 1000) deliveries.push([]);
    }
  }
  for (const batch of deliveries) {
    if (batch.length > 0) await db.insert(webhookDeliveries).values(batch);
  }
  return queued;
}

/**
 * One message to the chat channels subscribed to an event, in place of a burst of those events.
 * The type is only for rendering (`chat-messages.ts`): nobody can subscribe to it.
 */
export async function enqueueChatSummary(
  db: Executor,
  input: {
    subscribedTo: OutboundEventType;
    type: "partner.flagged_summary";
    data: { count: number };
    now: Date;
  },
): Promise<number> {
  const channels = (
    await db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.enabled, true), ne(webhookEndpoints.kind, "webhook")))
      .for("key share")
  ).filter((endpoint) => endpointMatches(endpoint, input.subscribedTo));
  if (channels.length === 0) return 0;
  const eventId = createId("evt");
  const created = Math.floor(input.now.getTime() / 1000);
  await db.insert(webhookDeliveries).values(
    channels.map((endpoint) => ({
      id: createId("whd"),
      endpointId: endpoint.id,
      eventId,
      eventType: input.type,
      payload: { id: eventId, type: input.type, created, data: input.data },
      nextAttemptAt: input.now,
    })),
  );
  return channels.length;
}

/**
 * Deletes finished deliveries older than `maxAgeDays` (sale events make the table grow fast).
 * Pending deliveries are never pruned: they are still being retried.
 */
export async function pruneFinishedWebhookDeliveries(
  db: Database,
  now: Date,
  maxAgeDays = 90,
): Promise<number> {
  const cutoff = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(webhookDeliveries)
    .where(and(lt(webhookDeliveries.createdAt, cutoff), ne(webhookDeliveries.status, "pending")))
    .returning({ id: webhookDeliveries.id });
  return deleted.length;
}

export type DeliveryResult = { delivered: number; retried: number; failed: number };

/** How long a claimed delivery is hidden from other workers while it is being sent. */
const CLAIM_LEASE_MS = 2 * 60 * 1000;

type ChatRenderContext = {
  partnerName: string | null;
  programName: string | null;
  locale: "en" | "zh";
  appUrl: string | null;
};

/**
 * Names for a chat message, looked up by the ids in its payload at send time (a deleted partner
 * or program falls back to "a partner"/"a program" in the renderer, never a failed delivery).
 */
async function chatContextFor(
  db: Database,
  delivery: typeof webhookDeliveries.$inferSelect,
  appUrl: string | null | undefined,
): Promise<ChatRenderContext> {
  const data = asRecord(asRecord(delivery.payload).data);
  const partnerId = typeof data.partner_id === "string" ? data.partner_id : null;
  const programId = typeof data.program_id === "string" ? data.program_id : null;
  const [partner, program, locale] = await Promise.all([
    partnerId
      ? db.select({ name: partners.name }).from(partners).where(eq(partners.id, partnerId))
      : [],
    programId
      ? db.select({ name: programs.name }).from(programs).where(eq(programs.id, programId))
      : [],
    instanceLocale(db),
  ]);
  return {
    partnerName: partner[0]?.name ?? null,
    programName: program[0]?.name ?? null,
    locale,
    appUrl: appUrl ?? null,
  };
}

/**
 * Sends due deliveries: webhooks as POST JSON with `BetterRewards-Signature` and
 * `Idempotency-Key` headers, chat destinations as a rendered message (no signature).
 * 2xx = delivered. Anything else retries with capped exponential backoff, then fails.
 * A delivery is claimed with SKIP LOCKED and a short lease (no row lock is held during the
 * HTTP call), so several workers never send the same delivery at the same time.
 */
export async function deliverDueWebhooks(
  db: Database,
  input: {
    authSecret: string;
    /** Still opens chat URLs sealed before an AUTH_SECRET rotation. */
    previousAuthSecret?: string;
    /** Linked from chat messages; null omits the link. */
    appUrl?: string | null;
    now: () => Date;
    fetch: typeof fetch;
    limit?: number;
    timeoutMs?: number;
    lookup?: DnsLookup;
    /** ALLOW_PRIVATE_WEBHOOK_URLS: send to http and private addresses too. */
    allowPrivate?: boolean;
    /** Told when each delivery that failed is due again. */
    onRetry?: (at: Date) => void;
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

    const chat =
      claimed.endpoint.kind === "webhook"
        ? undefined
        : await chatContextFor(db, claimed.delivery, input.appUrl);
    const outcome = await attempt(claimed.endpoint, claimed.delivery, { ...input, chat });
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
    const nextAttemptAt = new Date(input.now().getTime() + (delay ?? 0) * 1000);
    await db
      .update(webhookDeliveries)
      .set({
        status: delay === null ? "failed" : "pending",
        attempts,
        lastStatusCode: outcome.status,
        lastError: outcome.error,
        nextAttemptAt,
      })
      .where(eq(webhookDeliveries.id, claimed.delivery.id));
    if (delay === null) {
      result.failed++;
    } else {
      result.retried++;
      input.onRetry?.(nextAttemptAt);
    }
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
 * Sends a single test payload immediately to one endpoint and records the delivery attempt
 * without scheduling background retries: a signed `payout.confirmed` for webhooks, a rendered
 * `commission.created` sample for chat destinations.
 */
export async function sendTestWebhook(
  db: Database,
  input: {
    endpointId: string;
    authSecret: string;
    previousAuthSecret?: string;
    appUrl?: string | null;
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
  const isChat = endpoint.kind !== "webhook";
  const payload = isChat
    ? {
        id: eventId,
        type: "commission.created" as const,
        created: unixNow,
        test: true,
        data: {
          entry_id: "ent_test_000000000000",
          partner_id: "ptr_test_000000000000",
          partner_external_id: null,
          program_id: "prg_test_000000000000",
          customer_id: "cus_test_000000000000",
          first_sale: true,
          revenue: { amount: 9900, currency: "usd" },
          commission: { amount: 1500, currency: "usd" },
          available_at: unixNow + 30 * 24 * 60 * 60,
        },
      }
    : {
        id: eventId,
        type: "payout.confirmed" as const,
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
      eventType: payload.type,
      payload,
      nextAttemptAt: input.now,
    })
    .returning();
  if (!delivery) throw new Error("Webhook delivery insert returned nothing");

  const chat: ChatRenderContext | undefined = isChat
    ? await (async () => {
        const locale = await instanceLocale(db);
        return {
          partnerName: locale === "zh" ? "测试推广者" : "Test partner",
          programName: locale === "zh" ? "测试项目" : "Test program",
          locale,
          appUrl: input.appUrl ?? null,
        };
      })()
    : undefined;
  const outcome = await attempt(endpoint, delivery, {
    authSecret: input.authSecret,
    previousAuthSecret: input.previousAuthSecret,
    chat,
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

const CHAT_RECONNECT_ERROR =
  "Chat webhook address could not be read; reconnect this destination in Notifications & webhooks";

async function attempt(
  endpoint: typeof webhookEndpoints.$inferSelect,
  delivery: typeof webhookDeliveries.$inferSelect,
  input: {
    authSecret: string;
    previousAuthSecret?: string;
    chat?: ChatRenderContext;
    now: () => Date;
    fetch: typeof fetch;
    timeoutMs?: number;
    lookup?: DnsLookup;
    allowPrivate?: boolean;
  },
): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  let targetUrl = endpoint.url;
  let body: string;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "betterrewards-webhooks",
    "idempotency-key": delivery.eventId,
  };
  if (endpoint.kind === "webhook") {
    body = JSON.stringify(delivery.payload);
    headers[WEBHOOK_SIGNATURE_HEADER] = await signWebhookPayload({
      secret: endpointSecret(input.authSecret, endpoint.id),
      body,
      timestamp: Math.floor(input.now().getTime() / 1000),
    });
  } else {
    // A chat URL is a credential: it is opened only here, never logged or put in an error.
    if (!endpoint.urlEncrypted) return { ok: false, status: null, error: CHAT_RECONNECT_ERROR };
    const opened = decryptChatWebhookUrl(
      [input.authSecret, input.previousAuthSecret],
      endpoint.urlEncrypted,
    );
    if (!opened) return { ok: false, status: null, error: CHAT_RECONNECT_ERROR };
    try {
      validateChatWebhookUrl(opened, endpoint.kind);
    } catch {
      return { ok: false, status: null, error: CHAT_RECONNECT_ERROR };
    }
    targetUrl = opened;
    const text = renderChatMessage({
      kind: endpoint.kind,
      eventType: delivery.eventType,
      data: asRecord(asRecord(delivery.payload).data),
      partnerName: input.chat?.partnerName ?? null,
      programName: input.chat?.programName ?? null,
      locale: input.chat?.locale ?? "en",
      appUrl: input.chat?.appUrl ?? null,
    });
    body = JSON.stringify(chatRequestBody(endpoint.kind, text));
  }
  try {
    const network = isNetworkFetch(input.fetch);
    if (!input.allowPrivate) {
      await assertSafeOutboundUrl(targetUrl, {
        allowHttp: false,
        resolveDns: network,
        lookup: input.lookup,
      });
    }
    // Real requests connect only to the addresses that pass the check (no DNS rebinding).
    const send = network && !input.allowPrivate ? outboundFetch : input.fetch;
    const response = await send(targetUrl, {
      method: "POST",
      headers,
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
