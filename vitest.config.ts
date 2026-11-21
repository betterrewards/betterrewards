import { defineConfig } from "vitest/config";

// One root config; each workspace is a Vitest project so `pnpm test` runs everything once.
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/worker", "apps/app"],
  },
});
