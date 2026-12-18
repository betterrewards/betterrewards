import { createFileRoute } from "@tanstack/react-router";
import { createApplication } from "~/server/api/endpoints";
import { apiHandler } from "~/server/api/handler";

// Admin API: a partner application from outside, e.g. a partner directory.
export const Route = createFileRoute("/api/v1/applications")({
  server: { handlers: { POST: apiHandler("write:applications", createApplication) } },
});
