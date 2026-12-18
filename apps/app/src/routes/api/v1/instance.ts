import { createFileRoute } from "@tanstack/react-router";
import { getInstance } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: the product, its verified capabilities and the partner agreement version.
export const Route = createFileRoute("/api/v1/instance")({
  server: { handlers: { GET: apiHandler("read:instance", getInstance) } },
});
