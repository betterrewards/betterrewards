import type { BillingPlatform, BillingProvider } from "../../lib/provider-ids";
import type { BillingProviderInfo } from "../../lib/billing-providers";
import type { Database } from "../db/index";
import type { ProviderAdmin } from "../provider-admin";
import type { ProviderMode } from "../provider-config";
import type { JobSender, QueueName } from "../queue";
import type { PromotionCodeIssuer } from "./promotion-codes";
import type { StoreCapability } from "./store";

/**
 * What every billing integration offers the rest of the app. Each provider implements it in
 * `providers/<provider>/connector.ts` and is listed once in `connectors.ts`; the setup pages,
 * onboarding, webhooks, jobs, instance capabilities and core services read the list instead of
 * naming providers. `Env` is the part of the environment the provider reads.
 *
 * The client-safe half (name, tracking, default platforms, setup page) is the provider's entry in
 * `lib/billing-providers.ts`, spread into the connector. Provider-specific work (webhook
 * verification, store APIs, setup helpers) stays in the provider's own folder. Payments reach the
 * ledger through `canonical.ts` (stores) or the shared kernel in `ledger.ts` (Stripe).
 */
export type BillingConnector<Env = BillingEnvBase> = BillingProviderInfo & {
  /**
   * The connection as configured. Without `env` (no AUTH_SECRET to open secrets), from what the
   * database records alone.
   */
  connection(db: Database, env: Env | null): Promise<BillingConnection>;
  /** The provider's setup page and its owner actions. */
  admin: ProviderAdmin<Env>;
  /** Recent inbound events, for the setup page. */
  events: BillingEvents<Env>;
  /** Inbound webhook receiver, dispatched by provider id (`/api/webhooks/billing/<id>`). */
  webhook?: {
    rateLimit: "stripeWebhook" | "billingWebhook";
    rateLimitKey?: string;
    ingest(deps: BillingWebhookDeps<Env>): Promise<Response>;
  };
  /**
   * Events the webhook only records, processed later from a queue (so a slow provider API never
   * times the webhook out). Stores process inline through `canonical.ts` and have none.
   */
  inbox?: {
    queue: QueueName;
    process(deps: BillingJobDeps<Env>, data: unknown): Promise<unknown>;
    /** Re-enqueues events recorded but never picked up (e.g. the enqueue failed). */
    requeueStale(deps: BillingJobDeps<Env>): Promise<number>;
    /** Queues a processed event usually leads to, worked off right after the request too. */
    followUps: readonly QueueName[];
  };
  /** Mobile in-app conversion verification endpoint (`POST /api/track/conversion`). */
  conversion?: {
    platform: "ios" | "android";
    report(deps: BillingConversionDeps<Env>): Promise<Response>;
  };
  /** Periodic reconciliation, for providers whose notifications can be missed. */
  sync?: {
    queue: QueueName;
    run(deps: BillingJobDeps<Env>): Promise<object>;
  };
  /** An app store: its subscription catalog and the offers that mirror a program's discount. */
  store?: StoreCapability<Env>;
  /** The program coupon and partner promotion codes, when this provider keeps them. */
  promotionCodes?(deps: { db: Database; env: Env }): Promise<PromotionCodeIssuer | null>;
};

/** The secrets every provider's environment carries (stored credentials are encrypted). */
export type BillingEnvBase = { AUTH_SECRET: string; PREVIOUS_AUTH_SECRET?: string | undefined };

export type BillingDeps<Env> = { db: Database; env: Env; jobs: JobSender };

export type BillingWebhookDeps<Env> = BillingDeps<Env> & { request: Request };

export type BillingConversionDeps<Env> = BillingDeps<Env> & {
  body: Record<string, unknown>;
  cors: Record<string, string>;
};

export type BillingJobDeps<Env> = BillingDeps<Env> & {
  fetch?: typeof fetch;
  now: () => Date;
};

export type BillingEvents<Env> = {
  list(db: Database, limit: number): Promise<object[]>;
  /** Processes a recorded event again (from the setup page). */
  retry?(deps: BillingDeps<Env>, eventId: string): Promise<void>;
};

export type BillingConnection = {
  /** Credentials are saved and the integration is switched on. */
  connected: boolean;
  /** Proven to work. Stores are checked when saved; Stripe once its key and webhook are. */
  verified: boolean;
  mode: ProviderMode;
};

/** Ready to take payments: connected and proven. */
export function isReady(connection: BillingConnection): boolean {
  return connection.connected && connection.verified;
}

/** Canonical webhook URL for a registered billing provider. */
export function billingWebhookUrl(appUrl: string, provider: BillingProvider): string {
  return new URL(`/api/webhooks/billing/${provider}`, appUrl).toString();
}

/** A provider's setup view with the platforms it is advertised as covering (Admin API capabilities). */
export type WithPlatforms<View> = View & { platforms: BillingPlatform[] };
