import { describe, expect, it } from "vitest";
import { getContext } from "~/server/context";
import { databaseIdentity, databaseKey, normalizeConnectionString } from "~/server/db/index";
import { getEnv, parseEnv, withPlatformDefaults } from "~/server/env";
import { clientIp } from "~/server/http";
import { cronDueBetween, cronMatches, parseCron } from "~/server/jobs/cron";
import { cronAuthorized } from "~/server/jobs/cron-endpoint";
import { jobSchedules, scheduleEnvSchema } from "~/server/jobs/schedules";
import { msUntilNextHour, msUntilNextScheduledTick } from "~/server/jobs/serverless";
import { QUEUES } from "~/server/queue";
import {
  currentScope,
  noteQueuedJob,
  type RequestScope,
  runInScope,
  trackQueuedJobs,
  usesInlineJobs,
} from "~/server/runtime";

const at = (iso: string) => new Date(iso);

describe("cron matching (Cloudflare tick)", () => {
  it("matches the default schedules in UTC", () => {
    const every15 = parseCron("*/15 * * * *")!;
    expect(cronMatches(every15, at("2026-11-26T10:30:00Z"))).toBe(true);
    expect(cronMatches(every15, at("2026-11-26T10:31:00Z"))).toBe(false);
    const daily = parseCron("0 6 * * *")!;
    expect(cronMatches(daily, at("2026-11-26T06:00:59Z"))).toBe(true);
    expect(cronMatches(daily, at("2026-11-26T07:00:00Z"))).toBe(false);
    const report = parseCron("20 0 * * *")!;
    expect(cronMatches(report, at("2026-11-26T00:20:00Z"))).toBe(true);
  });

  it("handles ranges, lists, steps and the day-of-month or day-of-week rule", () => {
    const workdays = parseCron("0 9-17/4 * * 1-5")!;
    expect(cronMatches(workdays, at("2026-11-26T13:00:00Z"))).toBe(true); // Thursday 13:00
    expect(cronMatches(workdays, at("2026-11-28T13:00:00Z"))).toBe(false); // Saturday
    const firstOrSunday = parseCron("0 9 1 * 7")!;
    expect(cronMatches(firstOrSunday, at("2026-12-01T09:00:00Z"))).toBe(true); // the 1st
    expect(cronMatches(firstOrSunday, at("2026-11-29T09:00:00Z"))).toBe(true); // a Sunday
    expect(cronMatches(firstOrSunday, at("2026-11-30T09:00:00Z"))).toBe(false);
    expect(cronMatches(parseCron("5,35 * * * *")!, at("2026-11-26T10:35:00Z"))).toBe(true);
  });

  it("finds schedules that fell due since an irregular previous tick", () => {
    const every15 = parseCron("*/15 * * * *")!;
    const daily = parseCron("0 6 * * *")!;
    // Vercel Hobby: ticks 15 minutes apart give or take up to 15 minutes of jitter.
    expect(cronDueBetween(every15, at("2026-11-26T10:07:30Z"), at("2026-11-26T10:21:10Z"))).toBe(
      true,
    );
    expect(cronDueBetween(every15, at("2026-11-26T10:15:00Z"), at("2026-11-26T10:29:59Z"))).toBe(
      false,
    );
    // The 10:15 run belongs to the tick at 10:15, not to the next one.
    expect(cronDueBetween(every15, at("2026-11-26T10:00:00Z"), at("2026-11-26T10:15:00Z"))).toBe(
      true,
    );
    expect(cronDueBetween(daily, at("2026-11-26T05:52:00Z"), at("2026-11-26T06:09:00Z"))).toBe(
      true,
    );
    // After an outage a daily job still runs, but only within the last 24 hours.
    expect(cronDueBetween(daily, at("2026-11-20T00:00:00Z"), at("2026-11-26T05:00:00Z"))).toBe(
      true,
    );
    expect(cronDueBetween(daily, at("2026-11-26T06:00:00Z"), at("2026-11-26T06:00:00Z"))).toBe(
      false,
    );
  });

  it("rejects what it cannot evaluate", () => {
    for (const bad of ["", "* * * *", "61 * * * *", "*/0 * * * *", "0 6 * * MON", "5-1 * * * *"]) {
      expect({ bad, spec: parseCron(bad) }).toEqual({ bad, spec: null });
    }
  });

  it("lists the same schedules the Docker worker uses", () => {
    const env = scheduleEnvSchema.parse({ PAYOUT_BATCH_CRON: "0 9 1 * *" });
    const schedules = jobSchedules(env);
    expect(schedules.find((s) => s.queue === QUEUES.approveDue)?.cron).toBe("0 */6 * * *");
    expect(schedules.find((s) => s.queue === QUEUES.payoutBatch)?.cron).toBe("0 9 1 * *");
  });

  it("aligns the Docker inline tick scheduler to the next due UTC hour (+500ms cushion)", () => {
    expect(msUntilNextHour(Date.UTC(2026, 10, 26, 14, 0, 0, 0))).toBe(60 * 60 * 1000 + 500);
    expect(msUntilNextHour(Date.UTC(2026, 10, 26, 14, 30, 0, 0))).toBe(30 * 60 * 1000 + 500);
    expect(msUntilNextHour(Date.UTC(2026, 10, 26, 14, 59, 59, 900))).toBe(600);
    const defaults = jobSchedules(scheduleEnvSchema.parse({}));
    // At 12:00:00 UTC the next due default schedule is 18:00:00 UTC (6 hours away).
    expect(msUntilNextScheduledTick(defaults, Date.UTC(2026, 10, 26, 12, 0, 0, 0))).toBe(
      6 * 60 * 60 * 1000 + 500,
    );
    // At 14:30:00 UTC the next due default schedule is 18:00:00 UTC (3.5 hours away).
    expect(msUntilNextScheduledTick(defaults, Date.UTC(2026, 10, 26, 14, 30, 0, 0))).toBe(
      3.5 * 60 * 60 * 1000 + 500,
    );
  });

  it("enables inline jobs when JOBS_MODE=inline without needing a worker container", () => {
    expect(usesInlineJobs({ JOBS_MODE: "worker" })).toBe(false);
    expect(usesInlineJobs({ JOBS_MODE: "inline" })).toBe(true);
  });
});

describe("client IP", () => {
  const request = new Request("https://rewards.example.com/", {
    headers: {
      "cf-connecting-ip": "203.0.113.9",
      "x-forwarded-for": "198.51.100.1",
      "x-vercel-forwarded-for": "192.0.2.7, 10.0.0.2",
    },
  });

  it("reads Vercel's header on Vercel, where it is the default", () => {
    expect(clientIp(request, "vercel", undefined)).toBe("192.0.2.7");
    expect(withPlatformDefaults({ VERCEL: "1" }).TRUST_PROXY).toBe("vercel");
    expect(withPlatformDefaults({ VERCEL: "1", TRUST_PROXY: "false" }).TRUST_PROXY).toBe("false");
    expect(withPlatformDefaults({}).TRUST_PROXY).toBeUndefined();
  });

  it("reads CF-Connecting-IP on Cloudflare and X-Forwarded-For behind a proxy", () => {
    expect(clientIp(request, "cloudflare", undefined)).toBe("203.0.113.9");
    expect(clientIp(request, true, "10.0.0.1")).toBe("198.51.100.1");
    expect(clientIp(request, false, "10.0.0.1")).toBe("10.0.0.1");
    expect(clientIp(new Request("https://x.test/"), "cloudflare", undefined)).toBe("unknown");
  });

  it("ignores client-spoofed leftmost X-Forwarded-For entries behind appending proxies", () => {
    const spoofed = new Request("https://rewards.example.com/", {
      headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.42" },
    });
    expect(clientIp(spoofed, true, "10.0.0.1")).toBe("198.51.100.42");
    const twoHops = new Request("https://rewards.example.com/", {
      headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.42, 10.0.0.5" },
    });
    expect(clientIp(twoHops, true, "10.0.0.1", 2)).toBe("198.51.100.42");
  });
});

const call = (authorization?: string) =>
  new Request("https://rewards.example.com/api/cron/tick", {
    headers: authorization ? { authorization } : {},
  });

describe("cron endpoint secret", () => {
  const secret = "s".repeat(24);
  it("accepts only the bearer secret", () => {
    expect(cronAuthorized(call(`Bearer ${secret}`), secret)).toBe(true);
    expect(cronAuthorized(call(`Bearer ${secret}x`), secret)).toBe(false);
    expect(cronAuthorized(call(secret), secret)).toBe(false);
    expect(cronAuthorized(call(), secret)).toBe(false);
    expect(cronAuthorized(call("Bearer "), secret)).toBe(false);
  });
});

describe("jobs queued during a request", () => {
  it("are collected per request, so they can be worked off after the response", async () => {
    const [first, second] = await Promise.all([
      trackQueuedJobs(async () => {
        noteQueuedJob(QUEUES.stripeEvent);
        await Promise.resolve();
        noteQueuedJob(QUEUES.notification);
        return "a";
      }),
      trackQueuedJobs(async () => "b"),
    ]);
    expect(first.result).toBe("a");
    expect([...first.queued]).toEqual([QUEUES.stripeEvent, QUEUES.notification]);
    expect(second.queued.size).toBe(0);
    // Outside a request (the Docker worker) it is a no-op.
    expect(() => noteQueuedJob(QUEUES.notification)).not.toThrow();
  });
});

describe("request scope (Cloudflare)", () => {
  const env = parseEnv({
    APP_URL: "https://rewards.example.com",
    DATABASE_URL: "postgres://u:p@hyperdrive.local:5432/db",
    AUTH_SECRET: "x".repeat(32),
    EMAIL_TRANSPORT: "resend",
    RESEND_API_KEY: "re_test",
    EMAIL_FROM: "rewards@example.com",
  });
  const scope = (): RequestScope => ({ env, bindings: {} });

  it("gives each request its own context and environment", () => {
    expect(currentScope()).toBeUndefined();
    const first = scope();
    const second = scope();
    const [a1, a2] = runInScope(first, () => [getContext(), getContext()]);
    const b = runInScope(second, () => getContext());
    expect(a1).toBe(a2);
    expect(b).not.toBe(a1);
    expect(runInScope(first, () => getEnv().DATABASE_URL)).toBe(
      "postgres://u:p@hyperdrive.local:5432/db",
    );
    expect(a1?.db.$client.options.max).toBe(5);
  });
});

describe("hosted Postgres URLs", () => {
  it("spells sslmode=require as verify-full, which node-postgres already enforces", () => {
    expect(normalizeConnectionString("postgres://u:p@ep-x.neon.tech/db?sslmode=require")).toBe(
      "postgres://u:p@ep-x.neon.tech/db?sslmode=verify-full",
    );
    expect(
      normalizeConnectionString("postgres://u:p@h/db?sslmode=require&channel_binding=require"),
    ).toBe("postgres://u:p@h/db?sslmode=verify-full&channel_binding=require");
    for (const unchanged of [
      "postgres://u:p@localhost:5432/db",
      "postgres://u:p@h/db?sslmode=disable",
      "postgres://u:p@h/db?uselibpqcompat=true&sslmode=require",
    ]) {
      expect(normalizeConnectionString(unchanged)).toBe(unchanged);
    }
  });
});

const identity = (DATABASE_URL: string, TENANT_ID = "default") =>
  databaseIdentity({ DATABASE_URL, TENANT_ID });
const key = (DATABASE_URL: string) => databaseKey({ DATABASE_URL });

describe("databaseIdentity", () => {
  it("names the database without its password, so a rotated password keeps the same key", () => {
    expect(identity("postgres://u:old@h.hyperdrive.local:5432/db")).toBe(
      identity("postgres://u:new@h.hyperdrive.local:5432/db"),
    );
    expect(identity("postgres://u:p@h:5432/db")).not.toContain(":p@");
    // So is another tenant of the same database.
    expect(identity("postgres://u:p@h:5432/db", "acme")).not.toBe(
      identity("postgres://u:p@h:5432/db", "globex"),
    );
    // Another database, user or host is another key.
    for (const other of [
      "postgres://u:p@h:5432/other",
      "postgres://v:p@h:5432/db",
      "postgres://u:p@g:5432/db",
    ]) {
      expect(identity(other)).not.toBe(identity("postgres://u:p@h:5432/db"));
    }
    expect(identity("not a url")).toBe("default@not a url");
  });

  it("names what tenants share by the database and role alone", () => {
    expect(key("postgres://u:old@h:5432/db")).toBe(key("postgres://u:new@h:5432/db"));
    expect(key("postgres://owner:p@h:5432/db")).not.toBe(key("postgres://u:p@h:5432/db"));
  });
});
