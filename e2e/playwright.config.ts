import { defineConfig, devices } from "@playwright/test";

// One Playwright config for every browser suite, run against a compose stack started by a
// stack script (it exports APP_URL and the rest, see e2e/support/env.ts):
//
//   app         the merge gate (e2e/app.sh, every PR): an instance with no external accounts,
//               reset before each test, so tests are independent.
//   stripe      sandbox: the money path against a real Stripe test account (e2e/sandbox/stripe.sh).
//   revenuecat  sandbox: purchases in RevenueCat's Test Store (e2e/sandbox/revenuecat.sh).
//   paddle, polar, creem, dodo, waffo
//               sandbox: the web money path against each provider's test account, its webhooks
//               reaching the stack through a public tunnel (e2e/sandbox/<provider>.sh).
//
// The sandbox projects follow one real lifecycle (test clocks, store renewals) in order, so
// their files run serially; they are smoke checks against the outside world, not the gate.
const ci = Boolean(process.env.CI);

/** Options the suites' fixtures read (e2e/fixtures.ts). */
type SuiteOptions = { freshInstance: boolean };

export default defineConfig<SuiteOptions>({
  testDir: ".",
  outputDir: "../test-results/e2e",
  // One stack, one worker: tests share its database (the app project resets it per test).
  workers: 1,
  fullyParallel: false,
  forbidOnly: ci,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: ci
    ? [
        ["list"],
        ["github"],
        ["html", { outputFolder: "../playwright-report", open: "never" }],
        ["junit", { outputFile: "../reports/e2e-junit.xml" }],
      ]
    : [["list"], ["html", { outputFolder: "../playwright-report", open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.APP_URL ?? "http://localhost:3201",
    locale: "en-US",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    // A system Chrome when CHROMIUM points at one; Playwright's own Chromium otherwise.
    ...(process.env.CHROMIUM ? { launchOptions: { executablePath: process.env.CHROMIUM } } : {}),
  },
  projects: [
    {
      name: "app",
      testDir: "./app",
      use: { freshInstance: true },
      // The gate retries once in CI: a pass on retry is reported as flaky, not hidden.
      retries: ci ? 1 : 0,
    },
    {
      name: "stripe",
      testDir: "./sandbox",
      testMatch: "stripe.spec.ts",
      // Stripe test clocks advance and webhooks arrive within minutes, not seconds.
      timeout: 10 * 60_000,
      expect: { timeout: 30_000 },
    },
    {
      name: "revenuecat",
      testDir: "./sandbox",
      testMatch: "revenuecat.spec.ts",
      // No test timeout: steps wait on RevenueCat's clocks (Test Store renews every 5 minutes
      // and lapses up to 45 minutes after purchase), each bounded by its own poll timeout;
      // the workflow's timeout-minutes bounds the job.
      timeout: 0,
      expect: { timeout: 30_000 },
    },
    ...(["paddle", "polar", "creem", "dodo", "waffo"] as const).map((name) => ({
      name,
      testDir: "./sandbox",
      testMatch: `${name}.spec.ts`,
      // A hosted checkout, then webhooks delivered through the tunnel: minutes, not seconds.
      timeout: 10 * 60_000,
      expect: { timeout: 30_000 },
    })),
  ],
});
