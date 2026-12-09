import { defineConfig } from "@playwright/test";

// One worker, serial describe: the money path is a single stateful flow against one
// compose stack (see ci.sh). Each phase is its own test case for reporting/retries;
// server-side state is shared between them by design.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.mjs",
  workers: 1,
  timeout: 0,
  reporter: [["list"]],
  use: { actionTimeout: 30_000, navigationTimeout: 60_000 },
});
