import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, type PluginOption } from "vite";

// BR_TARGET picks the deployment:
//   node (default)  Nitro's Node server, .output/server/index.mjs, started with `node` in Docker.
//   vercel          Vercel's Build Output API (.vercel/output). The default when building on
//                   Vercel (VERCEL=1). BR_TICK_CRON sets how often Vercel calls /api/cron/tick.
//   cloudflare      A Cloudflare Worker (src/server.cloudflare.ts) built into dist/, deployed with
//                   `wrangler deploy`. Reads wrangler.jsonc (copy wrangler.example.jsonc).
const target = process.env.BR_TARGET || (process.env.VERCEL === "1" ? "vercel" : "node");
if (target !== "node" && target !== "vercel" && target !== "cloudflare") {
  throw new Error(`BR_TARGET must be "node", "vercel" or "cloudflare", got "${target}"`);
}

/** Every 15 minutes works on every Vercel plan (Hobby allows no more often); Pro: "* * * * *". */
const tickCron = process.env.BR_TICK_CRON || "*/15 * * * *";

async function platformPlugins(): Promise<PluginOption[]> {
  if (target === "cloudflare") {
    // Loaded only for this target, so other builds never touch wrangler.
    const { cloudflare } = await import("@cloudflare/vite-plugin");
    return [
      cloudflare({
        viteEnvironment: { name: "ssr" },
        configPath: process.env.WRANGLER_CONFIG ?? "wrangler.jsonc",
      }),
    ];
  }
  if (target === "vercel") {
    return [
      nitro({
        preset: "vercel",
        vercel: {
          functions: { maxDuration: 300 },
          // Vercel Schedules: background jobs, see src/routes/api/cron/tick.ts.
          config: {
            version: 3,
            schedules: {
              "betterrewards-jobs": {
                schedule: tickCron,
                path: "/api/cron/tick",
                requestMethod: "GET",
              },
            },
          },
        },
      }),
    ];
  }
  return [nitro({ preset: "node-server" })];
}

const platform = await platformPlugins();

export default defineConfig({
  server: { port: 3000 },
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
      // Workers send outbound requests with the platform fetch; keep Node's HTTP client out.
      ...(target === "cloudflare"
        ? { undici: fileURLToPath(new URL("./src/server/stubs/undici.ts", import.meta.url)) }
        : {}),
    },
  },
  plugins:
    target === "cloudflare"
      ? [...platform, tailwindcss(), tanstackStart(), viteReact()]
      : [tailwindcss(), tanstackStart(), ...platform, viteReact()],
});
