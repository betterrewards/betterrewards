import { createFileRoute } from "@tanstack/react-router";
import { getPartnerSummary } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: the partner account behind one membership.
export const Route = createFileRoute("/api/v1/partners/$partnerId/summary")({
  server: { handlers: { GET: apiHandler("read:partners", getPartnerSummary) } },
});
