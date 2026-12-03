import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { buildRobotsTxt } from "~/server/seo";

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () =>
        new Response(buildRobotsTxt(getContext().env.APP_URL), {
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "public, max-age=3600",
          },
        }),
    },
  },
});
