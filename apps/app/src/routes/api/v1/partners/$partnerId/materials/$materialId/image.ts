import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { getPartnerMaterialImage } from "~/server/api/partners";

// Admin API: an image material's bytes.
export const Route = createFileRoute("/api/v1/partners/$partnerId/materials/$materialId/image")({
  server: { handlers: { GET: apiHandler("read:partners", getPartnerMaterialImage) } },
});
