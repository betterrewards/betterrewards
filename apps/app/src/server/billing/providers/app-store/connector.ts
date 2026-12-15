import { z } from "zod";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { errorResponse, json } from "../../../http";
import { providerConfigStore } from "../../../provider-config";
import { QUEUES } from "../../../queue";
import { importStoreCatalog } from "../../../services/store-catalog";
import { listBillingEvents } from "../../events";
import { appStoreConfigInput } from "./schema";
import { configSave } from "../../../provider-admin";
import type { BillingConnector } from "../../connector";
import {
  type AppStoreEnv,
  disconnectAppStoreConfig,
  getAppStorePublicView,
  readAppStoreConfig,
  saveAppStoreConfig,
  testAppStoreConnection,
} from "./config";
import { ingestAppleWebhook, reportAppleConversion, syncAppleNotificationHistory } from "./process";
import { type AppleNotificationCheck, checkAppleNotificationUrls } from "./setup";
import { appleStore } from "./store";

const iosConversionSchema = z.object({
  platform: z.literal("ios"),
  transactionId: z
    .string()
    .trim()
    .regex(/^\d{1,32}$/, "Expected a numeric Apple StoreKit transactionId"),
  attributionId: z
    .string()
    .trim()
    .regex(/^clk_[0-9a-f]{32}$/)
    .optional(),
  externalAccountId: z.string().trim().min(1).max(128).optional(),
});

export const appStoreConnector = {
  ...billingProviderInfo("app_store"),
  async connection(db, env) {
    if (!env) {
      const state = await providerConfigStore("billing", "app_store").readState(db);
      return { connected: state?.enabled ?? false, verified: true, mode: state?.mode ?? "sandbox" };
    }
    const config = await readAppStoreConfig(db, env);
    return { connected: config.enabled, verified: true, mode: config.mode };
  },
  admin: {
    view: ({ db, env, appUrl }) => getAppStorePublicView(db, env, appUrl),
    save: configSave(appStoreConfigInput, async ({ db, env, appUrl }, input, actorUserId) => {
      await saveAppStoreConfig(db, env, { ...input, actorUserId });
      const cfg = await readAppStoreConfig(db, env);
      let notifications: AppleNotificationCheck | null = null;
      if (cfg.key && cfg.bundleId && cfg.enabled) {
        // Best effort, like Stripe's: the catalog is ready when the owner sets up a program, and
        // the owner hears if Apple keeps no notification history (read only: their URLs stay).
        const api = await appleStore.open(db, env);
        if (api) await importStoreCatalog(db, { app_store: api }, actorUserId).catch(() => null);
        notifications = await checkAppleNotificationUrls(db, env, appUrl).catch(() => null);
      }
      return { ok: true as const, notifications };
    }),
    disconnect: ({ db, env }, actorUserId) => disconnectAppStoreConfig(db, env, actorUserId),
    test: ({ db, env }) => testAppStoreConnection(db, env),
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "app_store", limit),
  },
  store: appleStore,
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "apple",
    ingest: (deps) => ingestAppleWebhook(deps),
  },
  conversion: {
    platform: "ios",
    async report({ body, db, env, jobs, cors }) {
      const parsed = iosConversionSchema.safeParse({ ...body, platform: "ios" });
      if (!parsed.success) {
        return errorResponse(
          400,
          "invalid_request",
          'Expected { platform: "ios", transactionId, attributionId?, externalAccountId? }',
          { headers: cors },
        );
      }
      const result = await reportAppleConversion({
        transactionId: parsed.data.transactionId,
        attributionId: parsed.data.attributionId,
        externalAccountId: parsed.data.externalAccountId,
        db,
        env,
        jobs,
      });
      if (!result.ok) {
        return errorResponse(result.status, result.code, result.message, { headers: cors });
      }
      return json(
        {
          ok: true,
          platform: "ios",
          duplicate: result.duplicate,
          type: result.type,
          transactionId: result.transactionId,
          outcome: result.outcome,
        },
        { headers: cors },
      );
    },
  },
  sync: {
    queue: QUEUES.appStoreSync,
    run: (deps) =>
      syncAppleNotificationHistory({
        db: deps.db,
        env: deps.env,
        jobs: deps.jobs,
        fetch: deps.fetch,
        now: deps.now,
      }),
  },
} satisfies BillingConnector<AppStoreEnv>;
