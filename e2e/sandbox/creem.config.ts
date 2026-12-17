import { defineConfig, devices } from "@playwright/test";

// The Creem sandbox project uses its own config because the shared e2e/playwright.config.ts
// has not been given a `creem` project yet (Phase 1 only touches creem.* files). It mirrors the
// shared config for the app origin (which e2e/sandbox/creem.sh points at the public tunnel).
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: ".",
  testMatch: "creem.spec.ts",
  outputDir: "../../test-results/e2e",
  workers: 1,
  fullyParallel: false,
  forbidOnly: ci,
  timeout: 10 * 60_000,
  expect: { timeout: 30_000 },
  reporter: ci
    ? [
        ["list"],
        ["github"],
        ["html", { outputFolder: "../../playwright-report", open: "never" }],
        ["junit", { outputFile: "../../reports/e2e-junit.xml" }],
      ]
    : [["list"], ["html", { outputFolder: "../../playwright-report", open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.APP_URL ?? "http://localhost:3400",
    locale: "en-US",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    ...(process.env.CHROMIUM ? { launchOptions: { executablePath: process.env.CHROMIUM } } : {}),
  },
});
