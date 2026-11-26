import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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
//                   `wrangler deploy`. The default in Workers Builds (WORKERS_CI=1). Reads
//                   wrangler.jsonc here (copy wrangler.example.jsonc), else the repository root's
//                   (the Deploy to Cloudflare button's).
const target =
  process.env.BR_TARGET ||
  (process.env.VERCEL === "1" ? "vercel" : process.env.WORKERS_CI === "1" ? "cloudflare" : "node");
if (target !== "node" && target !== "vercel" && target !== "cloudflare") {
  throw new Error(`BR_TARGET must be "node", "vercel" or "cloudflare", got "${target}"`);
}

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Every 15 minutes works on every Vercel plan (Hobby allows no more often); Pro: "* * * * *". */
const tickCron = process.env.BR_TICK_CRON || "*/15 * * * *";

async function platformPlugins(): Promise<PluginOption[]> {
  if (target === "cloudflare") {
    // Loaded only for this target, so other builds never touch wrangler.
    const { cloudflare } = await import("@cloudflare/vite-plugin");
    const appConfig = local("./wrangler.jsonc");
    const rootConfig = local("../../wrangler.jsonc");
    const configPath =
      process.env.WRANGLER_CONFIG ?? (existsSync(appConfig) ? appConfig : rootConfig);
    return [
      cloudflare({ viteEnvironment: { name: "ssr" }, configPath }),
      {
        // With the root config (Deploy to Cloudflare, Workers Builds), `wrangler deploy` runs at
        // the repository root: point it at the generated config, as the plugin does next to
        // apps/app/wrangler.jsonc.
        name: "betterrewards:root-deploy-config",
        apply: "build",
        closeBundle() {
          if (configPath !== rootConfig) return;
          mkdirSync(local("../../.wrangler/deploy"), { recursive: true });
          writeFileSync(
            local("../../.wrangler/deploy/config.json"),
            JSON.stringify({ configPath: "../../apps/app/dist/server/wrangler.json" }),
          );
        },
      },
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
