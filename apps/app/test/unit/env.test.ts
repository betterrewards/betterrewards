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
    expect(env.ADMIN_API_TOKEN).toBeUndefined();
    expect(env.OIDC_ALLOW_STAFF).toBe(false);
    expect(env.ALLOW_PRIVATE_WEBHOOK_URLS).toBe(false);
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.POWERED_BY).toBe(true);
    expect(env.CUSTOM_FAVICON).toBe(true);
    expect(env.HOSTING_MANAGE_URL).toBeUndefined();
    expect(env.HOSTING_PLAN).toBeUndefined();
    expect(env.HOSTING_NOTICE).toBeUndefined();
    expect(env.PARTNER_PORTAL_URL).toBeUndefined();
  });

  it("names the tenant only on a shared database", () => {
    expect(parseEnv(base).TENANT_ID).toBe("default");
    expect(parseEnv({ ...base, TENANT_ID: "" }).TENANT_ID).toBe("default");
    expect(parseEnv({ ...base, TENANT_ID: "acme-2" }).TENANT_ID).toBe("acme-2");
    for (const TENANT_ID of ["Acme", "acme/2", "-acme", "a".repeat(64)]) {
      expect(() => parseEnv({ ...base, TENANT_ID })).toThrow(/TENANT_ID/);
    }
  });

  it("parses hosted-instance hints from the environment", () => {
    const env = parseEnv({
      ...base,
      POWERED_BY: "false",
      CUSTOM_FAVICON: "false",
      HOSTING_MANAGE_URL: "https://betterrewards.network/hosting/inst_1",
      HOSTING_PLAN: " Growth plan, billed monthly. ",
      HOSTING_NOTICE: `  ${"a".repeat(400)}  `,
    });
    expect(env.POWERED_BY).toBe(false);
    expect(env.CUSTOM_FAVICON).toBe(false);
    expect(env.HOSTING_MANAGE_URL).toBe("https://betterrewards.network/hosting/inst_1");
    expect(env.HOSTING_PLAN).toBe("Growth plan, billed monthly.");
    expect(env.HOSTING_NOTICE).toHaveLength(300);
    expect(parseEnv({ ...base, POWERED_BY: "" }).POWERED_BY).toBe(true);
    expect(parseEnv({ ...base, CUSTOM_FAVICON: "" }).CUSTOM_FAVICON).toBe(true);
    expect(parseEnv({ ...base, HOSTING_NOTICE: "  " }).HOSTING_NOTICE).toBeUndefined();
    expect(() => parseEnv({ ...base, HOSTING_MANAGE_URL: "not a url" })).toThrow(
      /HOSTING_MANAGE_URL/,
    );
    expect(() => parseEnv({ ...base, POWERED_BY: "maybe" })).toThrow(/POWERED_BY/);
  });

  it("treats empty optional values as unset", () => {
    const env = parseEnv({
      ...base,
      STRIPE_API_KEY: "",
      PORTAL_DISCOVER_URL: "",
      PARTNER_PORTAL_URL: "",
      TRACKING_DOMAIN: "",
    });
    expect(env.STRIPE_API_KEY).toBeUndefined();
    expect(env.PORTAL_DISCOVER_URL).toBeUndefined();
    expect(env.PARTNER_PORTAL_URL).toBeUndefined();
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

  it("gives the Admin API token every scope unless told otherwise", () => {
    const token = "t".repeat(32);
    expect(parseEnv({ ...base, ADMIN_API_TOKEN: token }).ADMIN_API_TOKEN_SCOPES).toContain(
      "write:applications",
    );
    expect(
      parseEnv({
        ...base,
        ADMIN_API_TOKEN: token,
        ADMIN_API_TOKEN_SCOPES: "read:instance, read:programs",
      }).ADMIN_API_TOKEN_SCOPES,
    ).toEqual(["read:instance", "read:programs"]);
    expect(() => parseEnv({ ...base, ADMIN_API_TOKEN_SCOPES: "read:everything" })).toThrow(
      /unknown scopes/,
    );
    expect(() => parseEnv({ ...base, ADMIN_API_TOKEN: "short" })).toThrow(/ADMIN_API_TOKEN/);
  });

  it("needs the OIDC issuer, client id and secret together", () => {
    const oidc = {
      OIDC_ISSUER: "https://id.example.com",
      OIDC_CLIENT_ID: "client",
      OIDC_CLIENT_SECRET: "secret",
    };
    expect(parseEnv({ ...base, ...oidc }).OIDC_ISSUER).toBe("https://id.example.com");
    expect(parseEnv({ ...base, ...oidc, OIDC_ALLOW_STAFF: "true" }).OIDC_ALLOW_STAFF).toBe(true);
    expect(() => parseEnv({ ...base, OIDC_ISSUER: oidc.OIDC_ISSUER })).toThrow(/OIDC/);
  });

  it("makes OIDC the only way in when the owner can use it", () => {
    const oidc = {
      OIDC_ISSUER: "https://id.example.com",
      OIDC_CLIENT_ID: "client",
      OIDC_CLIENT_SECRET: "secret",
      OIDC_ALLOW_STAFF: "true",
    };
    expect(parseEnv({ ...base, ...oidc }).OIDC_ONLY).toBe(false);
    expect(parseEnv({ ...base, ...oidc, OIDC_ONLY: "true" }).OIDC_ONLY).toBe(true);
    expect(() => parseEnv({ ...base, OIDC_ONLY: "true" })).toThrow(/OIDC_ONLY/);
    expect(() =>
      parseEnv({ ...base, ...oidc, OIDC_ALLOW_STAFF: "false", OIDC_ONLY: "true" }),
    ).toThrow(/OIDC_ONLY/);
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
    expect(parseEnv(base).APP_STORE_MODE).toBeUndefined();
    expect(parseEnv({ ...base, APP_STORE_MODE: "" }).APP_STORE_MODE).toBeUndefined();
    expect(parseEnv({ ...base, APP_STORE_MODE: "sandbox" }).APP_STORE_MODE).toBe("sandbox");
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
