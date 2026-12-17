import { createHmac } from "node:crypto";
import { billingConnector, type BillingConnectorEnv } from "~/server/billing/connectors";
import type { WebBillingProvider } from "~/server/billing/web/credentials";
import type { Database } from "~/server/db/index";
import type { JobSender } from "~/server/queue";

/**
 * Posts a locally signed webhook for a web billing provider through the connector's webhook
 * handler (the same handler `/api/webhooks/billing/<provider>` dispatches to). The signer is a
 * parameter so each provider's suite can use its real signature format.
 */
export type WebhookSigner = (input: {
  body: string;
  secret: string;
  webhookId: string;
  timestamp: number;
}) => Record<string, string> | Promise<Record<string, string>>;

export async function postWebBillingWebhook(input: {
  provider: WebBillingProvider;
  body: string | Record<string, unknown>;
  secret?: string;
  db: Database;
  env: BillingConnectorEnv;
  jobs: JobSender;
  now?: Date;
  webhookId?: string;
  signer?: WebhookSigner;
  headers?: Record<string, string>;
}): Promise<Response> {
  const body = typeof input.body === "string" ? input.body : JSON.stringify(input.body);
  const now = input.now ?? new Date();
  const timestamp = Math.floor(now.getTime() / 1000);
  const webhookId = input.webhookId ?? `msg_${timestamp}`;
  const signed = input.signer
    ? await input.signer({
        body,
        secret: input.secret ?? "",
        webhookId,
        timestamp,
      })
    : {};
  // A caller without a signer still gets the Standard Webhooks headers, so a test can vary the
  // secret or tamper with the body around a real signature.
  const standardHeaders =
    !input.signer && input.secret
      ? standardWebhookSigner({
          body,
          secret: input.secret,
          webhookId,
          timestamp,
        })
      : {};
  const request = new Request(
    `https://rewards.example.com/api/webhooks/billing/${input.provider}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...standardHeaders,
        ...signed,
        ...input.headers,
      },
      body,
    },
  );
  const connector = billingConnector(input.provider);
  if (!connector.webhook) {
    throw new Error(`${input.provider} has no webhook handler yet`);
  }
  return connector.webhook.ingest({
    request,
    db: input.db,
    env: input.env,
    jobs: input.jobs,
  });
}

/** Standard Webhooks signing for tests of Polar/Dodo (node:crypto; tests are not Workers). */
export const standardWebhookSigner = (input: {
  body: string;
  secret: string;
  webhookId: string;
  timestamp: number;
}): Record<string, string> => {
  const { body, secret, webhookId, timestamp } = input;
  const encoded = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(encoded, "base64");
  const signature = createHmac("sha256", key)
    .update(`${webhookId}.${timestamp}.${body}`)
    .digest("base64");
  return {
    "webhook-id": webhookId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": `v1,${signature}`,
  };
};
