import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { getPartnerAnalytics } from "~/server/api/partners";

// Admin API: one membership's traffic and sales.
export const Route = createFileRoute("/api/v1/partners/$partnerId/analytics")({
  server: { handlers: { GET: apiHandler("read:partners", getPartnerAnalytics) } },
});
