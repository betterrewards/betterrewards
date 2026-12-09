import { defineConfig } from "@playwright/test";

// One worker, serial describe: TASK=check/lifecycle phases are one stateful flow
// against one stack and tunnel (see ci.sh); each phase is its own test case.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.mjs",
  workers: 1,
  timeout: 0,
  reporter: [["list"]],
  use: { actionTimeout: 30_000, navigationTimeout: 60_000 },
});
