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
  webhookEnv: keyof BillingConnectorEnv;
}[] = [
  { provider: "paddle", apiKeyEnv: "PADDLE_API_KEY", webhookEnv: "PADDLE_WEBHOOK_SECRET" },
  { provider: "polar", apiKeyEnv: "POLAR_ACCESS_TOKEN", webhookEnv: "POLAR_WEBHOOK_SECRET" },
  { provider: "creem", apiKeyEnv: "CREEM_API_KEY", webhookEnv: "CREEM_WEBHOOK_SECRET" },
  { provider: "dodo", apiKeyEnv: "DODO_API_KEY", webhookEnv: "DODO_WEBHOOK_SECRET" },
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
        [webhookEnv]: "env_secret_value",
      } as BillingConnectorEnv;
      const managedDeps = { ...baseDeps, env: managedEnv };
      const managed = await connector.admin.view(managedDeps);
      expect(managed).toMatchObject({
        source: "environment",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
      });
      expect(JSON.stringify(managed)).not.toContain("env_key_9999");
      expect(JSON.stringify(managed)).not.toContain("env_secret_value");
      const save = connector.admin.save;
      if (!save) throw new Error(`${provider} has no save action`);
      await expect(save.run(managedDeps, { apiKey: "new_key" }, "usr_owner")).rejects.toMatchObject(
        { code: "managed_by_environment" },
      );
      await expect(connector.admin.disconnect?.(managedDeps, "usr_owner")).rejects.toMatchObject({
        code: "managed_by_environment",
      });
      expect(await db.$count(billingProviderConfigs)).toBe(0);
    });
  }
});
