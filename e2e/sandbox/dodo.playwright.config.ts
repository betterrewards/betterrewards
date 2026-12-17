import { defineConfig, devices } from "@playwright/test";

// The Dodo Payments sandbox project (e2e/sandbox/dodo.spec.ts), kept beside its stack script so
// the shared gate config (e2e/playwright.config.ts) stays untouched by provider work.
export default defineConfig({
  testDir: ".",
  testMatch: "dodo.spec.ts",
  outputDir: "../../test-results/e2e-dodo",
  workers: 1,
  fullyParallel: false,
  timeout: 10 * 60_000,
  expect: { timeout: 30_000 },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.APP_URL ?? "http://localhost:3400",
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    ...(process.env.CHROMIUM ? { launchOptions: { executablePath: process.env.CHROMIUM } } : {}),
  },
  reporter: [["list"], ["html", { outputFolder: "../../playwright-report", open: "never" }]],
});
