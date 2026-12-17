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

describe("web billing provider skeletons", () => {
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
    it(`${provider}: saves credentials, renders its view and refuses environment-managed edits`, async () => {
      const connector = billingConnector(provider);
      const env = { AUTH_SECRET } as BillingConnectorEnv;
      const baseDeps = {
        db,
        env,
        jobs: JOBS,
        appUrl: "https://rewards.example.com",
        canEdit: true,
      };

      await expect(connector.connection(db, null)).resolves.toEqual({
        connected: false,
        verified: false,
        mode: "sandbox",
      });
      expect(await connector.events.list(db, 5)).toEqual([]);

      const offline = await connector.admin.view(baseDeps);
      // Once a provider's real implementation lands (Phase 1) it publishes its required events
      // and is covered by that provider's own integration suite instead of these skeleton checks.
      const requiredEvents = "requiredEvents" in offline ? offline.requiredEvents : null;
      if (Array.isArray(requiredEvents) && requiredEvents.length > 0) return;
      expect(offline).toMatchObject({
        connected: false,
        verified: false,
        mode: "sandbox",
        source: "none",
        apiKeyConfigured: false,
        webhookSecretConfigured: false,
        webhookUrl: `https://rewards.example.com/api/webhooks/billing/${provider}`,
        webhookEndpointManaged: false,
        requiredEvents: [],
        catalog: [],
        lastEventAt: null,
      });

      const save = connector.admin.save;
      if (!save) throw new Error(`${provider} has no save action`);
      await save.run(
        baseDeps,
        {
          apiKey: `${provider}_api_key_1234`,
          webhookSecret: `${provider}_webhook_secret`,
          mode: "live",
        },
        "usr_owner",
      );
      const conn = await connector.connection(db, env);
      expect(conn).toMatchObject({ connected: false, verified: false, mode: "live" });
      const saved = await connector.admin.view(baseDeps);
      expect(saved).toMatchObject({
        source: "database",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
        mode: "live",
      });
      expect(JSON.stringify(saved)).not.toContain(`${provider}_api_key_1234`);
      expect(JSON.stringify(saved)).not.toContain(`${provider}_webhook_secret`);

      // environment-managed credentials override and refuse edits/removal
      const managedEnv = {
        AUTH_SECRET,
        [apiKeyEnv]: "env_key_9999",
        [webhookEnv]: "env_secret",
      } as BillingConnectorEnv;
      const managedDeps = { ...baseDeps, env: managedEnv };
      expect(await connector.admin.view(managedDeps)).toMatchObject({
        source: "environment",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
      });
      await expect(save.run(managedDeps, { apiKey: "new_key" }, "usr_owner")).rejects.toMatchObject(
        { code: "managed_by_environment" },
      );
      await expect(connector.admin.disconnect?.(managedDeps, "usr_owner")).rejects.toMatchObject({
        code: "managed_by_environment",
      });

      await connector.admin.disconnect?.(baseDeps, "usr_owner");
      expect(await connector.admin.view(baseDeps)).toMatchObject({
        source: "none",
        apiKeyConfigured: false,
        webhookSecretConfigured: false,
      });
      await expect(connector.admin.test?.(baseDeps)).rejects.toMatchObject({
        code: "not_implemented",
      });
      expect(await db.$count(billingProviderConfigs)).toBe(0);
    });
  }
});
