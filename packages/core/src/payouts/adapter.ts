/**
 * Payout adapters move (or record) money outside better-rewards. The core never holds funds.
 * Built in: `manual` (CSV export, then the owner marks payouts paid) and `webhook` (a signed
 * `payout.confirmed` event per payout, keyed by the partner's external id). Stripe Connect,
 * PayPal or Wise can be added later as optional adapters implementing the same interface.
 */
export type PayoutAdapterName = "manual" | "webhook" | (string & {});

export type PayoutInstruction = {
  payoutId: string;
  batchId: string;
  partnerId: string;
  partnerExternalId: string | null;
  partnerEmail: string;
  currency: string;
  amount: number;
};

export type PayoutExecutionResult =
  /** Money moved (or the owner confirmed it); the payout and its entries become paid. */
  | { payoutId: string; status: "paid"; reference: string | null }
  /** Handed off; confirmation arrives later (e.g. the owner marks it paid). */
  | { payoutId: string; status: "submitted"; reference: string | null }
  | { payoutId: string; status: "failed"; error: string };

export interface PayoutAdapter {
  readonly name: PayoutAdapterName;
  execute(payouts: readonly PayoutInstruction[]): Promise<PayoutExecutionResult[]>;
}
