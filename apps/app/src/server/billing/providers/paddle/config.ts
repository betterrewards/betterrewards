import { eq } from "drizzle-orm";
import type { BillingConnection } from "../../connector";
import { billingEvents } from "../../../db/schema/index";
import type { Database } from "../../../db/index";
import type { StoredProviderState } from "../../../provider-config";
import { type WebBillingCredentials, webCredentialStore } from "../../web/credentials";
import { paddleModeFromApiKey } from "./client";
import type { PaddleEnv } from "./env";

/** Paddle's stored credentials, overridden by PADDLE_API_KEY / PADDLE_WEBHOOK_SECRET when set. */
export const paddleCredentials = webCredentialStore({
  provider: "paddle",
  env: (env: PaddleEnv) => ({
    apiKey: env.PADDLE_API_KEY,
    webhookSecret: env.PADDLE_WEBHOOK_SECRET,
    // Paddle keys say which environment issued them (pdl_sdbx_ / pdl_live_).
    mode: env.PADDLE_API_KEY ? (paddleModeFromApiKey(env.PADDLE_API_KEY) ?? undefined) : undefined,
  }),
});

export type PaddleConfigFlags = {
  hasApiKey?: boolean;
  hasWebhookSecret?: boolean;
  keyValid?: boolean;
  apiKeyLast4?: string;
  webhookEndpointId?: string | null;
  credentialsUpdatedAt?: string;
};

/**
 * The connection as configured: connected when the key and webhook secret are saved; verified
 * once the key was validated and the webhook is set up (or, for older rows, an event arrived).
 */
export async function resolvePaddleConnection(
  db: Database,
  env: PaddleEnv | null,
): Promise<{
  connection: BillingConnection;
  credentials: WebBillingCredentials | null;
  state: StoredProviderState | null;
  allowApiReads: boolean;
}> {
  const state = await paddleCredentials.readState(db);
  const eventCount = await db.$count(billingEvents, eq(billingEvents.provider, "paddle"));
  if (!env) {
    const flags = (state?.config ?? {}) as PaddleConfigFlags;
    const hasKey = flags.hasApiKey === true;
    const hasSecret = flags.hasWebhookSecret === true;
    const connected = state?.enabled !== false && hasKey && hasSecret;
    const keyValid = hasKey && (flags.keyValid === true || eventCount > 0);
    return {
      connection: {
        connected,
        verified: connected && keyValid,
        mode: state?.mode ?? "sandbox",
      },
      credentials: null,
      state,
      allowApiReads: false,
    };
  }
  const credentials = await paddleCredentials.read(db, env);
  const flags = (state?.config ?? {}) as PaddleConfigFlags;
  const connected =
    credentials.apiKey !== null && credentials.webhookSecret !== null && state?.enabled !== false;
  const keyValid =
    credentials.apiKey !== null &&
    (credentials.source === "environment" || flags.keyValid === true);
  const allowApiReads =
    credentials.apiKey !== null &&
    (credentials.source === "environment" || flags.keyValid === true);
  return {
    connection: { connected, verified: connected && keyValid, mode: credentials.mode },
    credentials,
    state,
    allowApiReads,
  };
}
