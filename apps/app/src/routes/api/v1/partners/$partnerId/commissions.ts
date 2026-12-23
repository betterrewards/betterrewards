import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { getPartnerCommissions } from "~/server/api/partners";

// Admin API: one membership's commissions.
export const Route = createFileRoute("/api/v1/partners/$partnerId/commissions")({
  server: { handlers: { GET: apiHandler("read:partners", getPartnerCommissions) } },
});
