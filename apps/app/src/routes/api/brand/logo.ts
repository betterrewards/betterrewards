import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { publicImageResponse } from "~/server/public-image";
import { getBrandLogo } from "~/server/services/branding";

const notFound = () => errorResponse(404, "not_found", "Brand logo not found");

// Publicly serves the uploaded brand logo for the app, join page, emails and partner directories.
export const Route = createFileRoute("/api/brand/logo")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const logo = await getBrandLogo(getContext().db);
        if (!logo) return notFound();
        return (await publicImageResponse(request, logo, async () => logo.data)) ?? notFound();
      },
    },
  },
});
