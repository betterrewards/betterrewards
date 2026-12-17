import { createHmac } from "node:crypto";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { providerConfigStore } from "../../apps/app/src/server/provider-config";
import type { Database } from "../../apps/app/src/server/db/index";
import type { WebBillingProvider } from "../../apps/app/src/server/billing/web/credentials";
import { env } from "./env";

// Seeding and locally signed deliveries for the web billing providers in the browser gate:
// no external account is needed (the provider's webhook is signed here and posted to the app).

/**
 * Writes a web provider's credentials directly in the shared provider config store, so the page
 * and the webhook handler see a connected provider without calling the provider's API.
 */
export async function seedWebBilling(
  db: Database,
  ownerId: string,
  provider: WebBillingProvider,
  input: {
    apiKey: string;
    webhookSecret: string;
    mode?: "sandbox" | "live";
    webhookEndpointId?: string;
  },
): Promise<void> {
  if (!env.authSecret) throw new Error("AUTH_SECRET is not set: the stack's secret seals it");
  await providerConfigStore("billing", provider).write(
    db,
    { AUTH_SECRET: env.authSecret, PREVIOUS_AUTH_SECRET: undefined },
    {
      enabled: true,
      mode: input.mode ?? "sandbox",
      config: input.webhookEndpointId ? { webhookEndpointId: input.webhookEndpointId } : {},
      secrets: { apiKey: input.apiKey, webhookSecret: input.webhookSecret },
      actorUserId: ownerId,
      audit: { provider, webhookEndpointManaged: Boolean(input.webhookEndpointId) },
    },
  );
}

/** Standard Webhooks headers (Polar, Dodo) for a locally signed delivery. */
export function standardWebhookHeaders(input: {
  body: string;
  secret: string;
  id: string;
  timestamp: number;
}): Record<string, string> {
  const encoded = input.secret.startsWith("whsec_") ? input.secret.slice(6) : input.secret;
  const key = Buffer.from(encoded, "base64");
  const signature = createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.${input.body}`)
    .digest("base64");
  return {
    "webhook-id": input.id,
    "webhook-timestamp": String(input.timestamp),
    "webhook-signature": `v1,${signature}`,
  };
}

/**
 * Posts a locally signed webhook to `/api/webhooks/billing/<provider>`. Pass `headers` from a
 * provider-specific signer (Paddle/Creem custom formats, or `standardWebhookHeaders`).
 */
export async function postWebBillingWebhook(
  request: APIRequestContext,
  provider: WebBillingProvider,
  input: {
    body: unknown;
    headers: Record<string, string>;
  },
): Promise<APIResponse> {
  return request.post(`/api/webhooks/billing/${provider}`, {
    headers: { "content-type": "application/json", ...input.headers },
    data: input.body,
  });
}
