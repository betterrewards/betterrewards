// Mutation score for the pure rules core only (packages/core): the one layer where
// mutants are cheap to run and line coverage alone already reads 100%, so mutation is
// the signal that assertions actually pin behaviour. Not a CI gate yet; run on demand
// with `pnpm mutate` and treat a falling score like a coverage regression.
export default {
  packageManager: "pnpm",
  plugins: ["@stryker-mutator/vitest-runner"],
  reporters: ["clear-text", "progress"],
  testRunner: "vitest",
  // The core project config is a defineProject whose include is relative to the
  // package root, so Stryker must run Vitest from packages/core.
  vitest: { configFile: "packages/core/vitest.config.ts", dir: "packages/core", related: false },
  coverageAnalysis: "perTest",
  mutate: ["packages/core/src/**/*.ts"],
  thresholds: { high: 80, low: 60, break: 60 },
  timeoutMS: 20000,
};
