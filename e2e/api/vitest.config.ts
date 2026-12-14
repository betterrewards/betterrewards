import { defineConfig } from "vitest/config";

// Sandbox API checks: the provider clients against the real Apple, Google Play, PayPal and
// Wise sandboxes. No browser, no app stack. They need credentials and the network, so they
// are not part of `pnpm test`; the e2e-* workflows run them (`pnpm test:sandbox <name>`).
// Tests within a file run in order (a payout is created, then read back); files are
// independent. Sandbox APIs are slow, hence the longer per-test budget.
export default defineConfig({
  cacheDir: "../../node_modules/.vite-sandbox",
  test: {
    name: "sandbox-api",
    root: import.meta.dirname,
    include: ["**/*.sandbox.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    reporters: process.env.GITHUB_ACTIONS === "true" ? ["default", "github-actions"] : ["default"],
  },
});
