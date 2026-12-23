import { createFileRoute } from "@tanstack/react-router";
import { apiHandler } from "~/server/api/handler";
import { leavePartnerProgram } from "~/server/api/partners";

// Admin API: leave the membership's program.
export const Route = createFileRoute("/api/v1/partners/$partnerId/leave")({
  server: { handlers: { POST: apiHandler("write:partner-accounts", leavePartnerProgram) } },
});
