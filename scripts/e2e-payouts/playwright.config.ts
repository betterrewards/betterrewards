import { defineConfig } from "@playwright/test";

// API-only sandbox regressions (no browser pages): the serial flow asserts Wise/PayPal
// sandbox state transitions through the real payout clients, one phase per test case.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  workers: 1,
  timeout: 0,
  reporter: [["list"]],
});
