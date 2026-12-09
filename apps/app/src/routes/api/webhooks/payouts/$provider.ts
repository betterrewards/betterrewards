import { createFileRoute } from "@tanstack/react-router";
import { isApiPayoutProvider } from "~/lib/payout-channels";
import { errorResponse } from "~/server/http";
import { handlePayoutWebhookRequest } from "~/server/payout-providers/webhook-route";

// Unified payout provider webhook endpoint: dispatches by registered payout provider id.
export const Route = createFileRoute("/api/webhooks/payouts/$provider")({
  server: {
    handlers: {
      POST: ({ params, request }) => {
        if (!isApiPayoutProvider(params.provider)) {
          return errorResponse(404, "unknown_provider", "Unknown payout provider");
        }
        return handlePayoutWebhookRequest(request, params.provider);
      },
    },
  },
});
