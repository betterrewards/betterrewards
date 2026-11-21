import { defineConfig } from "vite";

// Builds the browser snippet as one small classic script (IIFE) for <script async src>.
export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2019",
    lib: {
      entry: "src/browser/snippet.ts",
      formats: ["iife"],
      name: "BetterRewardsSnippet",
      fileName: () => "br.js",
    },
  },
});
