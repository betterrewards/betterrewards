import { describe, expect, it } from "vitest";
import { parseEnv } from "~/server/env";

const base = {
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/better_rewards",
  AUTH_SECRET: "x".repeat(32),
  OWNER_EMAIL: "Owner@Example.com",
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
    expect(env.OWNER_EMAIL).toBe("owner@example.com");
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

  it("rejects a short auth secret", () => {
    expect(() => parseEnv({ ...base, AUTH_SECRET: "short" })).toThrow(/AUTH_SECRET/);
  });
});
