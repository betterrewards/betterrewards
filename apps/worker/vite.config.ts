import { defineConfig } from "vite";

// Bundles the worker and its dependencies into one ESM file so the Docker image needs no
// node_modules for it. Shares the app image; only the start command differs.
export default defineConfig({
  build: {
    ssr: "src/index.ts",
    outDir: "dist",
    target: "node24",
    emptyOutDir: true,
    rollupOptions: {
      output: { entryFileNames: "index.mjs", format: "es" },
      // pg tries an optional native binding; it is never installed.
      external: ["pg-native"],
    },
  },
  ssr: { noExternal: true, target: "node" },
});
