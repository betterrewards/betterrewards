import { z } from "zod";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { errorResponse, json } from "../../../http";
import { providerConfigStore } from "../../../provider-config";
import { QUEUES } from "../../../queue";
import { importStoreCatalog } from "../../../services/store-catalog";
import { listBillingEvents } from "../../events";
import { googlePlayConfigInput } from "./schema";
import { configSave } from "../../../provider-admin";
import type { BillingConnector } from "../../connector";
import {
  disconnectGooglePlayConfig,
  getGooglePlayPublicView,
  type GooglePlayEnv,
  readGooglePlayConfig,
  saveGooglePlayConfig,
  testGooglePlayConnection,
} from "./config";
import { googlePlayStore } from "./store";
import {
  ingestGooglePlayWebhook,
  reportGooglePlayConversion,
  syncGooglePlayReconciliation,
} from "./process";

const androidConversionSchema = z.object({
  platform: z.literal("android"),
  purchaseToken: z.string().trim().min(1).max(512),
  productId: z.string().trim().min(1).max(128).optional(),
  purchaseKind: z.enum(["subscription", "one_time"]).optional(),
  attributionId: z
    .string()
    .trim()
    .regex(/^clk_[0-9a-f]{32}$/)
    .optional(),
  externalAccountId: z.string().trim().min(1).max(128).optional(),
});

export const googlePlayConnector = {
  ...billingProviderInfo("google_play"),
  async connection(db, env) {
    if (!env) {
      const state = await providerConfigStore("billing", "google_play").readState(db);
      return { connected: state?.enabled ?? false, verified: true, mode: state?.mode ?? "sandbox" };
    }
    const config = await readGooglePlayConfig(db, env);
    return { connected: config.enabled, verified: true, mode: config.mode };
  },
  admin: {
    view: ({ db, env, appUrl, canEdit }) => getGooglePlayPublicView(db, env, appUrl, canEdit),
    save: configSave(googlePlayConfigInput, async ({ db, env }, input, actorUserId) => {
      await saveGooglePlayConfig(db, env, { ...input, actorUserId });
      // Best effort: the base plans are ready when the owner sets up a program.
      if (input.enabled) {
        const api = await googlePlayStore.open(db, env);
        if (api) await importStoreCatalog(db, { google_play: api }, actorUserId).catch(() => null);
      }
      return { ok: true as const };
    }),
    disconnect: ({ db, env }, actorUserId) => disconnectGooglePlayConfig(db, env, actorUserId),
    test: ({ db, env }) => testGooglePlayConnection(db, env),
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "google_play", limit),
  },
  store: googlePlayStore,
  webhook: {
    rateLimit: "billingWebhook",
    rateLimitKey: "google-play",
    ingest: (deps) => ingestGooglePlayWebhook(deps),
  },
  conversion: {
    platform: "android",
    async report({ body, db, env, jobs, cors }) {
      const parsed = androidConversionSchema.safeParse({ ...body, platform: "android" });
      if (!parsed.success) {
        return errorResponse(
          400,
          "invalid_request",
          'Expected { platform: "android", purchaseToken, productId?, purchaseKind?, attributionId?, externalAccountId? }',
          { headers: cors },
        );
      }
      const result = await reportGooglePlayConversion({
        purchaseToken: parsed.data.purchaseToken,
        productId: parsed.data.productId,
        purchaseKind: parsed.data.purchaseKind,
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
          platform: "android",
          duplicate: result.duplicate,
          type: result.type,
          orderId: result.orderId,
          outcome: result.outcome,
        },
        { headers: cors },
      );
    },
  },
  sync: {
    queue: QUEUES.googlePlaySync,
    run: (deps) =>
      syncGooglePlayReconciliation({
        db: deps.db,
        env: deps.env,
        jobs: deps.jobs,
        now: deps.now,
      }),
  },
} satisfies BillingConnector<GooglePlayEnv>;
