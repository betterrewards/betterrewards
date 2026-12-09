import { describe, expect, it } from "vitest";
import { parseWorkerEnv } from "../src/env";

const base = { DATABASE_URL: "postgres://localhost/db", AUTH_SECRET: "x".repeat(32) };

describe("parseWorkerEnv", () => {
  it("applies defaults: approvals every 15 minutes, no automatic payout batches", () => {
    const env = parseWorkerEnv(base);
    expect(env.WORKER_CONCURRENCY).toBe(4);
    expect(env.APPROVE_CRON).toBe("*/15 * * * *");
    expect(env.PAYOUT_BATCH_CRON).toBe("");
    expect(env.STRIPE_API_KEY).toBeUndefined();
  });

  it("requires DATABASE_URL and AUTH_SECRET", () => {
    expect(() => parseWorkerEnv({})).toThrow(/DATABASE_URL[\s\S]*AUTH_SECRET/);
  });

  it("rejects malformed cron expressions", () => {
    expect(() => parseWorkerEnv({ ...base, APPROVE_CRON: "every hour" })).toThrow(/APPROVE_CRON/);
  });

  it("parses secret rotation and all billing/payout provider env vars identically to the app", () => {
    const env = parseWorkerEnv({
      ...base,
      PREVIOUS_AUTH_SECRET: "p".repeat(32),
      APPLE_IAP_BUNDLE_ID: "com.acme.app",
      APPLE_IAP_MODE: "live",
      GOOGLE_PLAY_PACKAGE_NAME: "com.acme.android",
      REVENUECAT_WEBHOOK_SECRET: "rc_wh_secret",
      PAYPAL_CLIENT_ID: "pp_id",
      PAYPAL_CLIENT_SECRET: "pp_sec",
      WISE_API_TOKEN: "wise_tok",
      WISE_PROFILE_ID: "12345",
      WISE_MODE: "",
    });
    expect(env.PREVIOUS_AUTH_SECRET).toBe("p".repeat(32));
    expect(env.APPLE_IAP_BUNDLE_ID).toBe("com.acme.app");
    expect(env.APPLE_IAP_MODE).toBe("live");
    expect(env.GOOGLE_PLAY_PACKAGE_NAME).toBe("com.acme.android");
    expect(env.REVENUECAT_WEBHOOK_SECRET).toBe("rc_wh_secret");
    expect(env.PAYPAL_CLIENT_ID).toBe("pp_id");
    expect(env.WISE_API_TOKEN).toBe("wise_tok");
    expect(env.WISE_MODE).toBeUndefined();
  });
});
