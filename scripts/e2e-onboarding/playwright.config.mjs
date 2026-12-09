import { defineConfig } from "@playwright/test";

// One worker, serial describe: the journeys are a single stateful flow against one
// compose stack (see ci.sh). Isolation is per step (each phase is its own test case
// with its own report/retries), not per browser context, by design.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.mjs",
  workers: 1,
  timeout: 0,
  reporter: [["list"]],
  use: { actionTimeout: 30_000, navigationTimeout: 60_000 },
});
