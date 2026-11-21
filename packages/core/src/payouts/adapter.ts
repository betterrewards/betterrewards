/**
 * Extension point for paying partners through a provider. The core never holds funds.
 * Built in is only the manual flow: CSV export, pay outside better-rewards, mark paid (which
 * sends a signed `payout.confirmed` notification). Stripe Connect, PayPal or Wise could be
 * added later as optional adapters implementing this interface.
 */
export type PayoutAdapterName = "manual" | (string & {});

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
