import type Stripe from "stripe";
import type { Database } from "../../../db/index";
import { billingEvents } from "../../../db/schema/index";
import { BodyTooLargeError, errorResponse, json, readBodyText } from "../../../http";
import { type JobSender, QUEUES } from "../../../queue";

const MAX_STRIPE_WEBHOOK_BYTES = 2 * 1024 * 1024;

/**
 * Thin webhook intake: verify the signature over the raw body, record the event once
 * (Stripe event id is the primary key), enqueue processing, return 200. Redeliveries of an
 * event already recorded are acknowledged without enqueueing again.
 */
export async function ingestStripeWebhook(input: {
  request: Request;
  stripe: Stripe;
  webhookSecret: string | undefined;
  db: Database;
  jobs: JobSender;
}): Promise<Response> {
  if (!input.webhookSecret) {
    return errorResponse(503, "not_configured", "STRIPE_WEBHOOK_SECRET is not set");
  }
  const signature = input.request.headers.get("stripe-signature");
  if (!signature) return errorResponse(400, "missing_signature", "Missing Stripe-Signature");

  let rawBody: string;
  try {
    rawBody = await readBodyText(input.request, MAX_STRIPE_WEBHOOK_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return errorResponse(413, "payload_too_large", "Webhook payload too large");
    }
    throw error;
  }
  let event: Stripe.Event;
  try {
    event = await input.stripe.webhooks.constructEventAsync(
      rawBody,
      signature,
      input.webhookSecret,
    );
  } catch {
    return errorResponse(400, "invalid_signature", "Signature verification failed");
  }

  const object = event.data.object as { id?: unknown };
  const inserted = await input.db
    .insert(billingEvents)
    .values({
      id: event.id,
      provider: "stripe",
      eventType: event.type,
      environment: event.livemode ? "Production" : "Sandbox",
      objectId: typeof object.id === "string" ? object.id : null,
      payload: event,
      providerCreatedAt: new Date(event.created * 1000),
    })
    .onConflictDoNothing({ target: [billingEvents.id, billingEvents.tenantId] })
    .returning({ id: billingEvents.id });

  if (inserted.length > 0) {
    await input.jobs.send(QUEUES.stripeEvent, { eventId: event.id }, { singletonKey: event.id });
  }
  return json({ received: true, duplicate: inserted.length === 0 });
}
