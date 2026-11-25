import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, type PluginOption } from "vite";

// BR_TARGET picks the deployment:
//   node (default)  Nitro's Node server, .output/server/index.mjs, started with `node` in Docker.
//   cloudflare      A Cloudflare Worker (src/server.cloudflare.ts) built into dist/, deployed with
//                   `wrangler deploy`. Reads wrangler.jsonc (copy wrangler.example.jsonc).
const target = process.env.BR_TARGET || "node";
if (target !== "node" && target !== "cloudflare") {
  throw new Error(`BR_TARGET must be "node" or "cloudflare", got "${target}"`);
}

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
  return [nitro({ preset: "node-server" })];
}

const platform = await platformPlugins();

export default defineConfig({
  server: { port: 3000 },
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins:
    target === "cloudflare"
      ? [...platform, tailwindcss(), tanstackStart(), viteReact()]
      : [tailwindcss(), tanstackStart(), ...platform, viteReact()],
});
