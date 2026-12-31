import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BillingConnectorEnv } from "~/server/billing/connectors";
import { billingConnector } from "~/server/billing/connectors";
import type { WebBillingProvider } from "~/server/billing/web/credentials";
import type { Database } from "~/server/db/index";
import { billingProviderConfigs } from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { seedUser } from "../helpers/factories";

const JOBS: JobSender = { send: async () => "job" };
const AUTH_SECRET = "a".repeat(32);

const PROVIDERS: {
  provider: WebBillingProvider;
  apiKeyEnv: keyof BillingConnectorEnv;
  /** Null when the provider signs webhooks with its own key, so there is no secret. */
  webhookEnv: keyof BillingConnectorEnv | null;
}[] = [
  { provider: "paddle", apiKeyEnv: "PADDLE_API_KEY", webhookEnv: "PADDLE_WEBHOOK_SECRET" },
  { provider: "polar", apiKeyEnv: "POLAR_ACCESS_TOKEN", webhookEnv: "POLAR_WEBHOOK_SECRET" },
  { provider: "creem", apiKeyEnv: "CREEM_API_KEY", webhookEnv: "CREEM_WEBHOOK_SECRET" },
  { provider: "dodo", apiKeyEnv: "DODO_API_KEY", webhookEnv: "DODO_WEBHOOK_SECRET" },
  { provider: "waffo", apiKeyEnv: "WAFFO_PRIVATE_KEY", webhookEnv: null },
];

// The contract every web provider shares through `web/credentials` and `web/view`; each provider's
// own suite (`<provider>.test.ts`) covers its API, setup and webhooks.
describe("web billing providers: shared setup contract", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  afterAll(async () => {
    await drop?.();
  });

  for (const { provider, apiKeyEnv, webhookEnv } of PROVIDERS) {
    it(`${provider}: starts disconnected, takes environment credentials and refuses edits to them`, async () => {
      const connector = billingConnector(provider);
      const env = { AUTH_SECRET } as BillingConnectorEnv;
      const baseDeps = {
        db,
        env,
        jobs: JOBS,
        appUrl: "https://rewards.example.com",
        canEdit: true,
      };

      await expect(connector.connection(db, null)).resolves.toMatchObject({
        connected: false,
        verified: false,
      });
      expect(await connector.events.list(db, 5)).toEqual([]);
      expect(connector.webhook).toBeDefined();
      expect(typeof connector.promotionCodes).toBe("function");

      expect(await connector.admin.view(baseDeps)).toMatchObject({
        connected: false,
        verified: false,
        source: "none",
        apiKeyConfigured: false,
        webhookSecretConfigured: false,
        webhookUrl: `https://rewards.example.com/api/webhooks/billing/${provider}`,
        catalog: [],
        lastEventAt: null,
      });

      // Environment-managed credentials override the database and refuse edits and removal.
      const managedEnv = {
        AUTH_SECRET,
        [apiKeyEnv]: "env_key_9999",
        ...(webhookEnv ? { [webhookEnv]: "env_secret_value" } : {}),
      } as BillingConnectorEnv;
      const managedDeps = { ...baseDeps, env: managedEnv };
      const managed = await connector.admin.view(managedDeps);
      expect(managed).toMatchObject({
        source: "environment",
        apiKeyConfigured: true,
        webhookSecretConfigured: webhookEnv !== null,
      });
      expect(JSON.stringify(managed)).not.toContain("env_key_9999");
      expect(JSON.stringify(managed)).not.toContain("env_secret_value");
      const save = connector.admin.save;
      if (!save) throw new Error(`${provider} has no save action`);
      await expect(
        save.run(managedDeps, { apiKey: "new_key", merchantId: "MER_1" }, "usr_owner"),
      ).rejects.toMatchObject({ code: "managed_by_environment" });
      await expect(connector.admin.disconnect?.(managedDeps, "usr_owner")).rejects.toMatchObject({
        code: "managed_by_environment",
      });
      expect(await db.$count(billingProviderConfigs)).toBe(0);
    });
  }

  // An instance configured only through its environment has no saved mode, so production keys must
  // not fall back to the sandbox API: the key says which (Paddle, Creem, Dodo), or POLAR_MODE
  // and WAFFO_MODE.
  const LIVE_ENV: { provider: WebBillingProvider; env: Partial<BillingConnectorEnv> }[] = [
    {
      provider: "paddle",
      env: { PADDLE_API_KEY: "pdl_live_apikey_01", PADDLE_WEBHOOK_SECRET: "s" },
    },
    {
      provider: "polar",
      env: { POLAR_ACCESS_TOKEN: "polar_oat_01", POLAR_WEBHOOK_SECRET: "s", POLAR_MODE: "live" },
    },
    { provider: "creem", env: { CREEM_API_KEY: "creem_live_01", CREEM_WEBHOOK_SECRET: "s" } },
    // Creem documents only creem_test_; a live key may carry no live prefix.
    { provider: "creem", env: { CREEM_API_KEY: "creem_01", CREEM_WEBHOOK_SECRET: "s" } },
    { provider: "dodo", env: { DODO_API_KEY: "dodo_live_01", DODO_WEBHOOK_SECRET: "s" } },
    { provider: "waffo", env: { WAFFO_PRIVATE_KEY: "key_01", WAFFO_MODE: "live" } },
  ];
  for (const { provider, env } of LIVE_ENV) {
    const key = Object.values(env)[0];
    it(`${provider}: production credentials from the environment (${key}) run in live mode`, async () => {
      const connection = await billingConnector(provider).connection(db, { AUTH_SECRET, ...env });
      expect(connection.mode).toBe("live");
    });
  }

  it("polar: a token from the environment stays in sandbox unless POLAR_MODE says live", async () => {
    const connection = await billingConnector("polar").connection(db, {
      AUTH_SECRET,
      POLAR_ACCESS_TOKEN: "polar_oat_01",
      POLAR_WEBHOOK_SECRET: "s",
    });
    expect(connection.mode).toBe("sandbox");
  });
});
