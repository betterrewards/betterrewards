import type { BillingProvider } from "../../../lib/provider-ids";
import type { Database } from "../../db/index";
import { BodyTooLargeError, errorResponse, json, readBodyText } from "../../http";
import type { JobSender } from "../../queue";
import { type CanonicalBillingEvent, recordAndApplyCanonicalEvent } from "../canonical";
import type { BillingEnvBase } from "../connector";

export type WebhookVerifier = (input: {
  headers: Headers;
  body: string;
  secret: string;
  now: Date;
}) => unknown;

export type WebhookTranslator = (
  rawEvent: unknown,
  verified: unknown,
) => CanonicalBillingEvent[] | Promise<CanonicalBillingEvent[]>;

const MAX_DEFAULT_BYTES = 1024 * 1024;

/**
 * Shared intake for web providers whose events are applied inline (like RevenueCat): verify the
 * signature over the raw body, translate to canonical events, dedupe and apply each one, answer
 * 200. Signature failure details are never echoed; a processing error answers 500 so the
 * provider redelivers.
 */
export async function ingestWebBillingWebhook(input: {
  request: Request;
  provider: BillingProvider;
  maxBytes?: number;
  secret: string | null | undefined;
  verify: WebhookVerifier;
  translate: WebhookTranslator;
  db: Database;
  jobs: JobSender;
  env: BillingEnvBase;
  now?: () => Date;
}): Promise<Response> {
  if (!input.secret) {
    return errorResponse(503, "not_configured", `${input.provider} billing is not configured`);
  }

  let rawBody: string;
  try {
    rawBody = await readBodyText(input.request, input.maxBytes ?? MAX_DEFAULT_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return errorResponse(413, "payload_too_large", "Webhook payload too large");
    }
    throw error;
  }

  const now = (input.now ?? (() => new Date()))();
  let verified: unknown;
  try {
    verified = await input.verify({
      headers: input.request.headers,
      body: rawBody,
      secret: input.secret,
      now,
    });
  } catch {
    return errorResponse(400, "invalid_signature", "Signature verification failed");
  }

  let rawEvent: unknown;
  try {
    rawEvent = JSON.parse(rawBody);
  } catch {
    return errorResponse(400, "invalid_payload", "Webhook payload is not valid JSON");
  }

  // A signed payload is the provider's own: a translation that throws (an API read it needed
  // failed, or a shape we do not handle yet) answers 500 so the provider redelivers, instead of a
  // 400 the provider takes as final. Translators return `ignored` events for what they skip.
  let events: CanonicalBillingEvent[];
  try {
    events = await input.translate(rawEvent, verified);
  } catch (error) {
    console.warn(`[${input.provider}] webhook translation failed`, error);
    return errorResponse(500, "processing_failed", "Failed to process webhook");
  }

  const outcomes: Record<string, unknown>[] = [];
  let duplicates = 0;
  try {
    for (const event of events) {
      const result = await recordAndApplyCanonicalEvent({
        db: input.db,
        jobs: input.jobs,
        authSecret: input.env.AUTH_SECRET,
        event,
        now,
      });
      if (result.duplicate) duplicates += 1;
      outcomes.push(result.outcome);
    }
  } catch {
    return errorResponse(500, "processing_failed", "Failed to process webhook");
  }

  return json({
    received: true,
    duplicate: events.length > 0 && duplicates === events.length,
    outcomes,
  });
}
