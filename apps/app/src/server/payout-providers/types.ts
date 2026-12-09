import type { PayeeMethod } from "@betterrewards/core";
import type { ApiPayoutProvider } from "../../lib/payout-channels";
import type { StructuredPayee } from "../../lib/payee-structured";
import type { Database } from "../db/index";
import type { ProviderAdmin, ProviderAdminDeps } from "../provider-admin";
import type { ProviderMode } from "../provider-config";

export type { ProviderMode };

export type ResolvedPayoutInstruction = {
  payoutId: string;
  batchId: string;
  idempotencyKey: string;
  partnerId: string;
  partnerName: string;
  partnerEmail: string;
  programName: string;
  businessName: string;
  currency: string;
  /** Minor units (e.g. 5000 = $50.00). */
  amount: number;
  payeeMethod: PayeeMethod;
  payeeDetails: string;
  structured: StructuredPayee | null;
  legalName: string | null;
};

export type ProviderSubmitResult =
  | {
      payoutId: string;
      outcome: "submitted";
      providerPayoutId: string | null;
      providerBatchId: string | null;
      providerStatus: string | null;
    }
  | {
      payoutId: string;
      /** Deterministic rejection before any transfer was created: safe to revert to pending. */
      outcome: "rejected";
      error: string;
    }
  | {
      payoutId: string;
      /** Network error, 5xx, or post-transfer failure: keep `submitted` and reconcile via sync. */
      outcome: "uncertain";
      providerPayoutId?: string | null;
      providerBatchId?: string | null;
      providerStatus?: string | null;
      error: string;
    };

export type SubmittedPayoutRecord = {
  payoutId: string;
  provider: ApiPayoutProvider;
  providerPayoutId: string | null;
  providerBatchId: string | null;
  providerStatus: string | null;
};

export type ProviderSyncResult =
  | {
      status: "paid";
      reference: string | null;
      providerPayoutId: string | null;
      providerStatus: string;
    }
  | {
      status: "failed";
      error: string;
      providerPayoutId: string | null;
      providerStatus: string;
    }
  | {
      status: "submitted";
      providerPayoutId: string | null;
      providerStatus: string | null;
    };

export type VerifiedProviderWebhookEvent = {
  eventId: string;
  eventType: string;
  /** Internal BetterRewards payout id when present (PayPal sender_item_id). */
  payoutId: string | null;
  /** Provider's own payout/transfer id (PayPal payout_item_id or Wise transfer id). */
  providerPayoutId: string | null;
  transition:
    | { kind: "paid"; reference: string | null; providerStatus: string }
    | { kind: "failed"; error: string; providerStatus: string }
    | { kind: "submitted"; providerStatus: string }
    | { kind: "ignore" };
  rawPayload: Record<string, unknown>;
};

export type ProviderBalance = { currency: string; amountMinor: number };

export type ProviderConnectionTestResult = {
  ok: boolean;
  mode: ProviderMode;
  message: string;
  profiles?: { id: string; type: string; name: string }[];
  balances?: ProviderBalance[];
};

export interface PayoutProviderClient {
  readonly name: ApiPayoutProvider;
  testConnection(): Promise<ProviderConnectionTestResult>;
  submitPayouts(items: readonly ResolvedPayoutInstruction[]): Promise<ProviderSubmitResult[]>;
  syncPayout(record: SubmittedPayoutRecord): Promise<ProviderSyncResult>;
  verifyWebhook(request: Request, rawBody: string): Promise<VerifiedProviderWebhookEvent>;
}

/**
 * What every API payout channel offers the payout service and the setup page: whether it is
 * switched on, a client (`PayoutProviderClient`: test, submit, sync, verify webhooks) and the
 * same owner actions as a billing connector (`ProviderAdmin`). Each channel implements it in
 * `providers/<provider>/provider.ts` and is listed once in `registry.ts`. The client-safe half
 * (name, payee methods) is its entry in `lib/payout-channels.ts`. `Env` is the part of the
 * environment the channel reads.
 */
export type PayoutProviderModule<Env = PayoutEnvBase> = {
  id: ApiPayoutProvider;
  /** Switched on with usable credentials. */
  isEnabled(db: Database, env: Env): Promise<boolean>;
  /** The channel's client, with whether it is switched on. */
  open(deps: {
    db: Database;
    env: Env;
    fetch?: typeof fetch;
  }): Promise<{ enabled: boolean; client: PayoutProviderClient }>;
  /** The setup card. Its view says whether the channel is on (for the payee methods offered). */
  admin: ProviderAdmin<Env> & {
    view(deps: ProviderAdminDeps<Env>): Promise<{ enabled: boolean }>;
  };
};

/** The secrets every channel's environment carries (stored credentials are encrypted). */
export type PayoutEnvBase = { AUTH_SECRET: string; PREVIOUS_AUTH_SECRET?: string | undefined };
