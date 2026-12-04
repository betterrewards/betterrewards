import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { getBrandLogo } from "~/server/services/branding";

// Publicly serves the uploaded brand logo for the app, join page, emails, and network directory.
export const Route = createFileRoute("/api/brand/logo")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const logo = await getBrandLogo(getContext().db);
        if (!logo) return errorResponse(404, "not_found", "Brand logo not found");
        const etag = `"${logo.hash}"`;
        const version = new URL(request.url).searchParams.get("v");
        const cacheControl =
          version === logo.hash ? "public, max-age=31536000, immutable" : "public, max-age=300";

        if (request.headers.get("if-none-match") === etag) {
          return new Response(null, {
            status: 304,
            headers: {
              etag,
              "cache-control": cacheControl,
              "cross-origin-resource-policy": "cross-origin",
            },
          });
        }

        const bytes = Buffer.from(logo.dataBase64, "base64");
        return new Response(bytes, {
          headers: {
            "content-type": logo.mimeType,
            "content-length": String(bytes.byteLength),
            etag,
            "cache-control": cacheControl,
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cross-origin-resource-policy": "cross-origin",
          },
        });
      },
    },
  },
});
