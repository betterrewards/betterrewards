import { defineConfig } from "vitest/config";

// One root config; each workspace is a Vitest project so `pnpm test` runs everything once.
// In GitHub Actions: failures are annotated on the PR's lines (github-actions) and a JUnit
// report is written for the job's artifact; locally only the default console output.
const ci = process.env.GITHUB_ACTIONS === "true";

export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "plugins/*/*/vitest.config.ts",
      "apps/worker",
      "apps/app",
      "apps/app/vitest.components.config.ts",
    ],
    reporters: ci ? ["default", "github-actions", "junit"] : ["default"],
    outputFile: { junit: "reports/vitest-junit.xml" },
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary", "html"],
      // Count every logic-layer source file, not only the ones a test happened to import,
      // so a new untested module lowers the number instead of hiding outside the
      // denominator. Presentation (components/routes) is excluded here: interactive
      // components are covered by the app-components project and pages by e2e/app,
      // whose coverage vitest cannot harvest.
      include: [
        "apps/app/src/server/**/*.ts",
        "apps/app/src/lib/**/*.ts",
        "apps/worker/src/**/*.ts",
        "packages/*/src/**/*.ts",
        "plugins/*/*/src/**/*.ts",
      ],
      exclude: [
        "**/test/**",
        "**/*.test.ts",
        "**/dist/**",
        "**/db/migrations/**",
        // Entrypoint glue (process wiring and signal handling), exercised by the live
        // worker-jobs runs instead of unit tests.
        "apps/worker/src/index.ts",
      ],
      // Baselines on this logic-only denominator: lines 75.0, statements 73.2,
      // branches 67.41, functions 70.43; packages/core 100% lines, protocol 98.7%,
      // plugins/billing 91.3%, server/services 83.8%, server/billing 74.2%. Global and
      // per-area thresholds sit just below those numbers so coverage can only ratchet up;
      // raise them as the suite grows, never lower them to make a run pass.
      thresholds: {
        lines: 74,
        statements: 72,
        branches: 66,
        functions: 69,
        "packages/core/**": { lines: 95, branches: 90, statements: 95, functions: 95 },
        "packages/protocol/**": { lines: 90, branches: 75 },
        "packages/sdk/**": { lines: 90 },
        "plugins/billing/**": { lines: 85, branches: 70 },
        "plugins/clients/**": { lines: 80, branches: 70 },
        "apps/app/src/server/services/**": { lines: 80 },
        "apps/app/src/server/billing/**": { lines: 72, branches: 62 },
        "apps/worker/**": { lines: 85 },
      },
    },
  },
});
