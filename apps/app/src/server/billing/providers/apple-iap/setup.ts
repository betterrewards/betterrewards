import {
  type AppStoreConnectClient,
  type AppStoreNotificationUrls,
  createAppStoreConnectClient,
} from "@betterrewards/apple-iap";
import { billingWebhookUrl } from "../../connector";
import type { Database } from "../../../db/index";
import { ServiceError } from "../../../services/errors";
import { type AppleIapEnv, readAppleIapConfig } from "./config";

// Setup help that needs the App Store Connect API key: picking the app, and checking that App
// Store Server Notifications are on. The instance never changes the app's notification URLs:
// Apple allows one per environment, and the owner's own backend may be using it.

export type AppleNotificationCheck = {
  /** The instance's endpoint, for owners who want Apple to notify it. */
  webhookUrl: string;
  current: AppStoreNotificationUrls;
  /**
   * Environments without a URL. Apple records Notification History only once a V2 URL is set,
   * so the 12-hour renewal and refund sync finds nothing there.
   */
  missing: ("production" | "sandbox")[];
};

async function connectClient(
  db: Database,
  env: AppleIapEnv,
  options: { fetch?: typeof fetch; client?: AppStoreConnectClient },
) {
  const cfg = await readAppleIapConfig(db, env);
  if (!cfg.key) {
    throw new ServiceError(
      "apple_connect_not_configured",
      "Add the App Store Connect API key first",
      400,
    );
  }
  return {
    cfg,
    client: options.client ?? createAppStoreConnectClient({ ...cfg.key, fetch: options.fetch }),
  };
}

/** Apps the key can see, so the owner picks the bundle id instead of typing it. */
export async function listAppleApps(
  db: Database,
  env: AppleIapEnv,
  options: { fetch?: typeof fetch; client?: AppStoreConnectClient } = {},
) {
  const { client } = await connectClient(db, env, options);
  return (await client.listApps()).toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Reads the app's App Store Server Notifications URLs (read only) and says which are missing. */
export async function checkAppleNotificationUrls(
  db: Database,
  env: AppleIapEnv,
  appUrl: string,
  options: { fetch?: typeof fetch; client?: AppStoreConnectClient } = {},
): Promise<AppleNotificationCheck | null> {
  const { cfg, client } = await connectClient(db, env, options);
  if (!cfg.bundleId) return null;
  const appId = await client.findAppId(cfg.bundleId);
  if (!appId) return null;
  const current = await client.getNotificationUrls(appId);
  return {
    webhookUrl: billingWebhookUrl(appUrl, "apple_iap"),
    current,
    missing: [
      ...(current.production ? [] : ["production" as const]),
      ...(current.sandbox ? [] : ["sandbox" as const]),
    ],
  };
}
