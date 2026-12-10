import { defineConfig } from "@playwright/test";

// API-only sandbox checks (no browser pages): serial phases assert the real Google Play
// Developer API responses through the plugin client, one phase per test case.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  workers: 1,
  timeout: 0,
  reporter: [["list"]],
});
