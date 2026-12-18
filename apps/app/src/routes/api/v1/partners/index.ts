import { createFileRoute } from "@tanstack/react-router";
import { listPartners } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: partner memberships, oldest change first, by cursor or updated_since.
export const Route = createFileRoute("/api/v1/partners/")({
  server: { handlers: { GET: apiHandler("read:partners", listPartners) } },
});
