import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { getPartnerPayouts } from "~/server/api/partners";

// Admin API: one membership's payouts.
export const Route = createFileRoute("/api/v1/partners/$partnerId/payouts")({
  server: { handlers: { GET: apiHandler("read:partners", getPartnerPayouts) } },
});
