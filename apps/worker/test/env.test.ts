import { describe, expect, it } from "vitest";
import { parseWorkerEnv } from "../src/env";

const base = { DATABASE_URL: "postgres://localhost/db", AUTH_SECRET: "x".repeat(32) };

describe("parseWorkerEnv", () => {
  it("applies defaults: approvals every 15 minutes, no automatic payout batches", () => {
    const env = parseWorkerEnv(base);
    expect(env.WORKER_CONCURRENCY).toBe(4);
    expect(env.APPROVE_CRON).toBe("*/15 * * * *");
    expect(env.PAYOUT_BATCH_CRON).toBe("");
    expect(env.PAYOUT_ADAPTER).toBe("manual");
    expect(env.STRIPE_API_KEY).toBeUndefined();
  });

  it("requires DATABASE_URL and AUTH_SECRET", () => {
    expect(() => parseWorkerEnv({})).toThrow(/DATABASE_URL[\s\S]*AUTH_SECRET/);
  });

  it("rejects malformed cron expressions", () => {
    expect(() => parseWorkerEnv({ ...base, APPROVE_CRON: "every hour" })).toThrow(/APPROVE_CRON/);
  });
});
