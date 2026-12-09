import type { PayeeMethod } from "@betterrewards/core";
import type { ApiPayoutProvider } from "../../lib/payout-channels";
import type { StructuredPayee } from "../../lib/payee-structured";

export type ProviderMode = "sandbox" | "live";

export type PayPalResolvedConfig = {
  provider: "paypal";
  enabled: boolean;
  mode: ProviderMode;
  source: "environment" | "database" | "none";
  clientId: string | null;
  clientSecret: string | null;
  webhookId: string | null;
};

export type WiseResolvedConfig = {
  provider: "wise";
  enabled: boolean;
  mode: ProviderMode;
  source: "environment" | "database" | "none";
  apiToken: string | null;
  profileId: string | null;
  sourceCurrency: string | null;
  scaPrivateKeyPem: string | null;
  scaPublicKeyPem: string | null;
};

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
