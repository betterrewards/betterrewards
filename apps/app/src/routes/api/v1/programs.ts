import { createFileRoute } from "@tanstack/react-router";
import { listPrograms } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: every program and its terms.
export const Route = createFileRoute("/api/v1/programs")({
  server: { handlers: { GET: apiHandler("read:programs", listPrograms) } },
});
