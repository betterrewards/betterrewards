import { createFileRoute } from "@tanstack/react-router";
import { createWebhookEndpointRoute, listWebhookEndpoints } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: list and add webhook endpoints.
export const Route = createFileRoute("/api/v1/webhook-endpoints/")({
  server: {
    handlers: {
      GET: apiHandler("write:webhooks", listWebhookEndpoints),
      POST: apiHandler("write:webhooks", createWebhookEndpointRoute),
    },
  },
});
