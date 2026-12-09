import { defineConfig } from "vitest/config";

// One root config; each workspace is a Vitest project so `pnpm test` runs everything once.
export default defineConfig({
  test: {
    projects: ["packages/*", "plugins/*/*/vitest.config.ts", "apps/worker", "apps/app"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      exclude: ["**/test/**", "**/*.test.ts", "**/dist/**", "**/routeTree.gen.ts"],
      // Baseline when coverage was wired up (578 tests): lines 81.79, statements 79.31,
      // branches 70.51, functions 76.29. Thresholds sit just below it so coverage can only
      // ratchet up; raise them as the suite grows, never lower them to make a run pass.
      thresholds: { lines: 80, statements: 78, branches: 69, functions: 75 },
    },
  },
});
