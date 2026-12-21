import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { type ConfigEnv, defineConfig, type PluginOption } from "vite";

// BR_TARGET picks the deployment:
//   node (default)  Nitro's Node server, .output/server/index.mjs, started with `node` in Docker.
//   vercel          Vercel's Build Output API (.vercel/output). The default when building on
//                   Vercel (VERCEL=1). BR_TICK_CRON sets how often Vercel calls /api/cron/tick.
//   cloudflare      A Cloudflare Worker (src/server.cloudflare.ts) built into .cloudflare/output/,
//                   deployed with `cf deploy --prebuilt`. The default in Workers Builds
//                   (WORKERS_CI=1). Uses cloudflare.config.ts here (copy
//                   cloudflare.config.example.ts); without one it builds the Worker with no
//                   bindings, which the repository root's wrangler.jsonc (the Deploy to
//                   Cloudflare button's) or a host's own Worker (scripts/worker/build.mjs) wrap.
const target =
  process.env.BR_TARGET ||
  (process.env.VERCEL === "1" ? "vercel" : process.env.WORKERS_CI === "1" ? "cloudflare" : "node");
if (target !== "node" && target !== "vercel" && target !== "cloudflare") {
  throw new Error(`BR_TARGET must be "node", "vercel" or "cloudflare", got "${target}"`);
}

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The Worker without a deployment's settings: its entry and the runtime it needs. A deployment's
 * cloudflare.config.ts must offer at least this compatibility date and these flags.
 */
const WORKER_WITHOUT_BINDINGS = {
  name: "betterrewards",
  entrypoint: "./src/server.cloudflare.ts",
  compatibilityDate: "2026-11-01",
  compatibilityFlags: ["nodejs_compat"],
  env: {},
};

/**
 * What .dev.vars sets, as secret bindings. The plugin hands the Worker only the local values its
 * config declares, and cloudflare.config.ts leaves secrets undeclared, so `pnpm dev:cf` declares
 * them here. Builds never do: a deployment's secrets live in Cloudflare.
 */
function devVarBindings(mode: string): Record<string, { type: "secret" }> {
  const file = [`./.dev.vars.${mode}`, "./.dev.vars"].map(local).find((path) => existsSync(path));
  if (!file) return {};
  const names = Object.keys(parseEnv(readFileSync(file, "utf8")));
  return Object.fromEntries(names.map((name) => [name, { type: "secret" as const }]));
}

/** Daily works on every Vercel plan (Hobby allows once per day); Pro: "* * * * *". */
const tickCron = process.env.BR_TICK_CRON || "0 6 * * *";

async function platformPlugins({ command, mode }: ConfigEnv): Promise<PluginOption[]> {
  if (target === "cloudflare") {
    // Loaded only for this target, so other builds never touch it.
    const { cloudflare } = await import("@cloudflare/vite-plugin");
    const ownConfig = existsSync(local("./cloudflare.config.ts"));
    return [
      cloudflare({
        viteEnvironment: { name: "ssr" },
        // The plugin reads cloudflare.config.ts next to this file when there is one.
        config: (loaded) => {
          const worker = ownConfig ? loaded.worker : WORKER_WITHOUT_BINDINGS;
          if (command !== "serve" || !worker) return { ...loaded, worker };
          return {
            ...loaded,
            worker: { ...worker, env: { ...worker.env, ...devVarBindings(mode) } },
          };
        },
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

export default defineConfig(async (env) => {
  const platform = await platformPlugins(env);
  return {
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
    // `cf deploy` uploads the Worker's source maps, so its stack traces point at the sources.
    ...(target === "cloudflare" ? { environments: { ssr: { build: { sourcemap: true } } } } : {}),
    plugins:
      target === "cloudflare"
        ? [...platform, tailwindcss(), tanstackStart(), viteReact()]
        : [tailwindcss(), tanstackStart(), ...platform, viteReact()],
  };
});
