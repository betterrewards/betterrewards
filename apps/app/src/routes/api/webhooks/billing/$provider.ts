import { createFileRoute } from "@tanstack/react-router";
import { isBillingProvider } from "~/server/billing/connectors";
import { handleBillingWebhookRequest } from "~/server/billing/webhook-route";
import { errorResponse } from "~/server/http";

// Unified billing provider webhook endpoint: dispatches by registered billing provider id.
export const Route = createFileRoute("/api/webhooks/billing/$provider")({
  server: {
    handlers: {
      POST: ({ params, request }) => {
        if (!isBillingProvider(params.provider)) {
          return errorResponse(404, "unknown_provider", "Unknown billing provider");
        }
        return handleBillingWebhookRequest(request, params.provider);
      },
    },
  },
});
