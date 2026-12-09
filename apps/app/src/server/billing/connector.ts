import type { BillingPlatform, BillingProvider } from "@betterrewards/protocol";
import type { Database } from "../db/index";
import type { ProviderMode } from "../provider-config";
import type { JobSender, QueueName } from "../queue";
import type { AppleIapEnv } from "./providers/apple-iap/config";
import type { GooglePlayEnv } from "./providers/google-play/config";
import type { RevenueCatEnv } from "./providers/revenuecat/config";
import type { StripeCredentialEnv } from "./providers/stripe/credentials";

/**
 * What every billing integration offers the rest of the app. Each provider implements it in
 * `providers/<provider>/connector.ts` and is listed once in `connectors.ts`; onboarding, the
 * network capabilities, platform defaults and scheduled reconciliation read the list instead
 * of naming providers.
 *
 * Provider-specific work (webhook verification, setup pages, store catalogs) stays in the
 * provider's own folder. Payments reach the ledger through `canonical.ts` (stores) or the
 * shared kernel in `ledger.ts` (Stripe).
 */
export type BillingConnector = {
  id: BillingProvider;
  /** Platforms advertised until the owner picks (`billing_provider_platforms`). */
  defaultPlatforms: readonly BillingPlatform[];
  /** Which proof the launch checklist asks for: the web snippet, or an app's purchase event. */
  tracking: "web" | "app";
  /**
   * The connection as configured. Without `env` (no AUTH_SECRET to open secrets), from what the
   * database records alone.
   */
  connection(db: Database, env: BillingConnectorEnv | null): Promise<BillingConnection>;
  /** Periodic reconciliation, for providers whose notifications can be missed. */
  sync?: {
    queue: QueueName;
    run(deps: BillingSyncDeps): Promise<unknown>;
  };
};

export type BillingConnection = {
  /** Credentials are saved and the integration is switched on. */
  connected: boolean;
  /** Proven to work. Stores are checked when saved; Stripe once its key and webhook are. */
  verified: boolean;
  mode: ProviderMode;
};

export type BillingConnectorEnv = AppleIapEnv & GooglePlayEnv & RevenueCatEnv & StripeCredentialEnv;

export type BillingSyncDeps = {
  db: Database;
  authSecret: string;
  jobs: JobSender;
  fetch?: typeof fetch;
  now: () => Date;
};

/** Ready to take payments: connected and proven. */
export function isReady(connection: BillingConnection): boolean {
  return connection.connected && connection.verified;
}

/** A provider's setup view with the platforms it is advertised as covering on the network. */
export type WithPlatforms<View> = View & { platforms: BillingPlatform[] };
