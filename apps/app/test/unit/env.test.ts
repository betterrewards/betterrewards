import { describe, expect, it } from "vitest";
import { parseEnv } from "~/server/env";

const base = {
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/betterrewards",
  AUTH_SECRET: "x".repeat(32),
  SMTP_HOST: "smtp.example.com",
  EMAIL_FROM: "Rewards <rewards@example.com>",
};

describe("parseEnv", () => {
  it("accepts the minimal configuration", () => {
    const env = parseEnv(base);
    expect(env.APP_URL).toBe("http://localhost:3000");
    expect(env.TRACKING_DOMAIN).toBeUndefined();
    expect(env.NETWORK_URL).toBeUndefined();
    expect(env.TRUST_PROXY).toBe(false);
  });

  it("treats empty optional values as unset", () => {
    const env = parseEnv({ ...base, STRIPE_API_KEY: "", NETWORK_URL: "", TRACKING_DOMAIN: "" });
    expect(env.STRIPE_API_KEY).toBeUndefined();
    expect(env.NETWORK_URL).toBeUndefined();
    expect(env.TRACKING_DOMAIN).toBeUndefined();
  });

  it("treats empty strings from docker compose as unset", () => {
    const env = parseEnv({
      ...base,
      SMTP_SECURE: "",
      TRUST_PROXY: "",
      SMTP_USER: "",
      SMTP_PASSWORD: "",
    });
    expect(env.SMTP_SECURE).toBe(false);
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.SMTP_USER).toBeUndefined();
  });

  it("accepts only app.betterrewards.network or local dev hosts for NETWORK_URL", () => {
    expect(
      parseEnv({ ...base, NETWORK_URL: "https://app.betterrewards.network" }).NETWORK_URL,
    ).toBe("https://app.betterrewards.network");
    expect(parseEnv({ ...base, NETWORK_URL: "http://localhost:3101" }).NETWORK_URL).toBe(
      "http://localhost:3101",
    );
    expect(parseEnv({ ...base, NETWORK_URL: "http://host.docker.internal:3101" }).NETWORK_URL).toBe(
      "http://host.docker.internal:3101",
    );
    expect(() => parseEnv({ ...base, NETWORK_URL: "https://custom.network.example" })).toThrow(
      /NETWORK_URL/,
    );
  });

  it("rejects a tracking domain with a scheme", () => {
    expect(() => parseEnv({ ...base, TRACKING_DOMAIN: "https://go.example.com" })).toThrow(
      /TRACKING_DOMAIN/,
    );
  });

  it("requires SMTP settings for magic link sign-in", () => {
    const { SMTP_HOST: _host, ...withoutSmtp } = base;
    expect(() => parseEnv(withoutSmtp)).toThrow(/SMTP_HOST/);
  });

  it("derives implicit TLS from the SMTP port", () => {
    expect(parseEnv(base).SMTP_SECURE).toBe(false);
    expect(parseEnv({ ...base, SMTP_PORT: "465" }).SMTP_SECURE).toBe(true);
    expect(parseEnv({ ...base, SMTP_PORT: "465", SMTP_SECURE: "false" }).SMTP_SECURE).toBe(false);
  });

  it("requires SMTP user and password together", () => {
    expect(() => parseEnv({ ...base, SMTP_USER: "mailer" })).toThrow(/SMTP_PASSWORD/);
  });

  it("picks the mail transport and requires what it needs", () => {
    expect(parseEnv(base).EMAIL_TRANSPORT).toBe("smtp");
    expect(parseEnv({ ...base, EMAIL_TRANSPORT: "" }).EMAIL_TRANSPORT).toBe("smtp");
    const { SMTP_HOST: _host, ...noSmtp } = base;
    expect(() => parseEnv({ ...noSmtp, EMAIL_TRANSPORT: "resend" })).toThrow(/RESEND_API_KEY/);
    expect(
      parseEnv({ ...noSmtp, EMAIL_TRANSPORT: "resend", RESEND_API_KEY: "re_test" }).EMAIL_TRANSPORT,
    ).toBe("resend");
    expect(parseEnv({ ...noSmtp, EMAIL_TRANSPORT: "cloudflare" }).EMAIL_TRANSPORT).toBe(
      "cloudflare",
    );
    expect(() => parseEnv({ ...base, EMAIL_TRANSPORT: "sendgrid" })).toThrow(/EMAIL_TRANSPORT/);
  });

  it("trusts the Cloudflare client IP header only when asked", () => {
    expect(parseEnv({ ...base, TRUST_PROXY: "true" }).TRUST_PROXY).toBe(true);
    expect(parseEnv({ ...base, TRUST_PROXY: "cloudflare" }).TRUST_PROXY).toBe("cloudflare");
    expect(() => parseEnv({ ...base, TRUST_PROXY: "yes" })).toThrow(/TRUST_PROXY/);
  });

  it("turns the cron endpoint on with a long enough secret", () => {
    expect(parseEnv(base).CRON_SECRET).toBeUndefined();
    expect(parseEnv({ ...base, CRON_SECRET: "" }).CRON_SECRET).toBeUndefined();
    expect(parseEnv({ ...base, CRON_SECRET: "c".repeat(32) }).CRON_SECRET).toBe("c".repeat(32));
    expect(() => parseEnv({ ...base, CRON_SECRET: "short" })).toThrow(/CRON_SECRET/);
    expect(parseEnv({ ...base, TRUST_PROXY: "vercel" }).TRUST_PROXY).toBe("vercel");
  });

  it("rejects a short auth secret", () => {
    expect(() => parseEnv({ ...base, AUTH_SECRET: "short" })).toThrow(/AUTH_SECRET/);
  });

  it("accepts optional secret rotation and proxy hop count", () => {
    expect(parseEnv(base).PREVIOUS_AUTH_SECRET).toBeUndefined();
    expect(parseEnv(base).TRUST_PROXY_HOPS).toBe(1);
    expect(parseEnv({ ...base, PREVIOUS_AUTH_SECRET: "" }).PREVIOUS_AUTH_SECRET).toBeUndefined();
    expect(parseEnv({ ...base, PREVIOUS_AUTH_SECRET: "p".repeat(32) }).PREVIOUS_AUTH_SECRET).toBe(
      "p".repeat(32),
    );
    expect(() => parseEnv({ ...base, PREVIOUS_AUTH_SECRET: "short" })).toThrow(
      /PREVIOUS_AUTH_SECRET/,
    );
    expect(parseEnv({ ...base, TRUST_PROXY_HOPS: "2" }).TRUST_PROXY_HOPS).toBe(2);
    expect(() => parseEnv({ ...base, TRUST_PROXY_HOPS: "0" })).toThrow(/TRUST_PROXY_HOPS/);
  });

  it("parses optional provider modes and rejects invalid ones", () => {
    expect(parseEnv(base).APPLE_IAP_MODE).toBeUndefined();
    expect(parseEnv({ ...base, APPLE_IAP_MODE: "" }).APPLE_IAP_MODE).toBeUndefined();
    expect(parseEnv({ ...base, APPLE_IAP_MODE: "sandbox" }).APPLE_IAP_MODE).toBe("sandbox");
    expect(parseEnv({ ...base, PAYPAL_MODE: "live" }).PAYPAL_MODE).toBe("live");
    expect(() => parseEnv({ ...base, WISE_MODE: "staging" })).toThrow(/WISE_MODE/);
  });

  it("parses JOBS_MODE (worker by default, inline for single-container / Neon scale-to-zero)", () => {
    expect(parseEnv(base).JOBS_MODE).toBe("worker");
    expect(parseEnv({ ...base, JOBS_MODE: "" }).JOBS_MODE).toBe("worker");
    expect(parseEnv({ ...base, JOBS_MODE: "inline" }).JOBS_MODE).toBe("inline");
    expect(() => parseEnv({ ...base, JOBS_MODE: "redis" })).toThrow(/JOBS_MODE/);
  });
});
