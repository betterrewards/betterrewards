import { createFileRoute } from "@tanstack/react-router";
import { asc } from "drizzle-orm";
import { getContext } from "~/server/context";
import { programs } from "~/server/db/schema";
import { buildSitemapXml } from "~/server/seo";
import { isProgramDiscoverable } from "~/server/services/program-lifecycle";

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: async () => {
        const ctx = getContext();
        const now = new Date();
        const rows = await ctx.db
          .select({
            slug: programs.slug,
            status: programs.status,
            endsAt: programs.endsAt,
            listed: programs.listed,
            updatedAt: programs.updatedAt,
          })
          .from(programs)
          .orderBy(asc(programs.createdAt));
        // Invite-only programs stay out: their join pages are for whoever has the link.
        const openPrograms = rows.filter((program) => isProgramDiscoverable(program, now));
        return new Response(buildSitemapXml(ctx.env.APP_URL, openPrograms), {
          headers: {
            "content-type": "application/xml; charset=utf-8",
            "cache-control": "public, max-age=300",
          },
        });
      },
    },
  },
});
