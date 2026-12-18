import { createFileRoute } from "@tanstack/react-router";
import { getDailyReport } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: counts per UTC day.
export const Route = createFileRoute("/api/v1/reports/daily")({
  server: { handlers: { GET: apiHandler("read:reports", getDailyReport) } },
});
