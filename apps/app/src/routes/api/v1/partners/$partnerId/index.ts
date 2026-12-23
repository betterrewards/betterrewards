import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { updatePartner } from "~/server/api/partners";

// Admin API: rename a partner.
export const Route = createFileRoute("/api/v1/partners/$partnerId/")({
  server: { handlers: { PATCH: apiHandler("write:partner-accounts", updatePartner) } },
});
