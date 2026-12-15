import { describe, expect, it } from "vitest";
import { parseWorkerEnv, workerMailer } from "../src/env";

const base = { DATABASE_URL: "postgres://localhost/db", AUTH_SECRET: "x".repeat(32) };

describe("parseWorkerEnv", () => {
  it("applies defaults: top-of-the-hour schedules for Neon scale-to-zero, no auto payout batches", () => {
    const env = parseWorkerEnv(base);
    expect(env.WORKER_CONCURRENCY).toBe(4);
    expect(env.JOBS_MODE).toBe("worker");
    expect(parseWorkerEnv({ ...base, JOBS_MODE: "inline" }).JOBS_MODE).toBe("inline");
    expect(env.APPROVE_CRON).toBe("0 */6 * * *");
    expect(env.WEBHOOK_DELIVERY_CRON).toBe("0 */6 * * *");
    expect(env.NETWORK_SYNC_CRON).toBe("0 */6 * * *");
    expect(env.EXCHANGE_RATES_CRON).toBe("0 18 * * *");
    expect(env.PAYOUT_BATCH_CRON).toBe("");
    expect(env.STRIPE_API_KEY).toBeUndefined();
    // Every enabled default cron aligns to the 6-hour UTC grid so serverless Postgres wakes at most 4x/day.
    const defaultCrons = [
      env.APPROVE_CRON,
      env.WEBHOOK_DELIVERY_CRON,
      env.MAINTENANCE_CRON,
      env.PROGRAM_SWEEP_CRON,
      env.PAYOUT_SCHEDULE_CRON,
      env.PAYOUT_SYNC_CRON,
      env.APPLE_IAP_SYNC_CRON,
      env.GOOGLE_PLAY_SYNC_CRON,
      env.EXCHANGE_RATES_CRON,
      env.STORE_INFO_SYNC_CRON,
      env.NETWORK_SYNC_CRON,
      env.NETWORK_REPORT_CRON,
    ];
    for (const expression of defaultCrons) {
      expect(expression.split(/\s+/)[0]).toBe("0");
    }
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

describe("workerMailer", () => {
  it("skips mail when no sender or no usable transport is configured", () => {
    expect(workerMailer(parseWorkerEnv({ ...base, RESEND_API_KEY: "re_test" }))).toBeNull();
    expect(
      workerMailer(
        parseWorkerEnv({ ...base, EMAIL_FROM: "a@example.com", EMAIL_TRANSPORT: "resend" }),
      ),
    ).toBeNull();
    expect(
      workerMailer(
        parseWorkerEnv({ ...base, EMAIL_FROM: "a@example.com", EMAIL_TRANSPORT: "cloudflare" }),
      ),
    ).toBeNull();
    expect(workerMailer(parseWorkerEnv({ ...base, EMAIL_FROM: "a@example.com" }))).toBeNull();
  });

  it("builds a mailer for resend and smtp configurations", () => {
    expect(
      workerMailer(
        parseWorkerEnv({
          ...base,
          EMAIL_FROM: "a@example.com",
          EMAIL_TRANSPORT: "resend",
          RESEND_API_KEY: "re_test",
        }),
      ),
    ).not.toBeNull();
    expect(
      workerMailer(
        parseWorkerEnv({ ...base, EMAIL_FROM: "a@example.com", SMTP_HOST: "smtp.example.com" }),
      ),
    ).not.toBeNull();
  });
});
