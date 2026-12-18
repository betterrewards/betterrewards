import { createFileRoute } from "@tanstack/react-router";
import { openApiDocument } from "~/server/api/openapi";
import { json } from "~/server/http";

// The Admin API's OpenAPI document. Public: it describes the API and holds no data.
export const Route = createFileRoute("/api/v1/openapi.json")({
  server: {
    handlers: {
      GET: () =>
        json(openApiDocument(), {
          headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
        }),
    },
  },
});
