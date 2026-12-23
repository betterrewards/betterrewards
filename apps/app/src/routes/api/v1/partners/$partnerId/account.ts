import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { deletePartnerAccount } from "~/server/api/partners";

// Admin API: delete a partner's account.
export const Route = createFileRoute("/api/v1/partners/$partnerId/account")({
  server: { handlers: { DELETE: apiHandler("write:partner-accounts", deletePartnerAccount) } },
});
