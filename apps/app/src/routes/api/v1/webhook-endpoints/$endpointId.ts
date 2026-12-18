import { createFileRoute } from "@tanstack/react-router";
import { deleteWebhookEndpointRoute } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: remove a webhook endpoint.
export const Route = createFileRoute("/api/v1/webhook-endpoints/$endpointId")({
  server: { handlers: { DELETE: apiHandler("write:webhooks", deleteWebhookEndpointRoute) } },
});
