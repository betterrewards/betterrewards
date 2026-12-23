import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { getPartnerMaterials } from "~/server/api/partners";

// Admin API: what a program gives its partners to post.
export const Route = createFileRoute("/api/v1/partners/$partnerId/materials/")({
  server: { handlers: { GET: apiHandler("read:partners", getPartnerMaterials) } },
});
