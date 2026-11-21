import { createFileRoute } from "@tanstack/react-router";

// Liveness probe for Docker/Caddy. Readiness (DB reachable) is added with the database layer.
export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: () => Response.json({ ok: true }, { headers: { "cache-control": "no-store" } }),
    },
  },
});
