import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { getPartnerPayee, savePartnerPayee } from "~/server/api/partners";

// Admin API: how a partner is paid.
export const Route = createFileRoute("/api/v1/partners/$partnerId/payee")({
  server: {
    handlers: {
      GET: apiHandler("write:partner-accounts", getPartnerPayee),
      PUT: apiHandler("write:partner-accounts", savePartnerPayee),
    },
  },
});
