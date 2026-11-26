/**
 * Extension point for paying partners through a provider. The core never holds funds.
 * Supports manual payouts (CSV export + mark paid) as well as PayPal Payouts API and
 * Wise Business API.
 */
export type PayoutAdapterName = "manual" | "paypal" | "wise" | (string & {});

export type ApiPayoutProvider = "paypal" | "wise";

export const PAYEE_METHODS = ["paypal", "wise", "bank_transfer", "alipay", "other"] as const;
export type PayeeMethod = (typeof PAYEE_METHODS)[number];

export type EnabledPayoutProviders = {
  paypal: boolean;
  wise: boolean;
};

/**
 * Payout methods a partner can choose from, filtered by the API channels the owner has enabled:
 * - Wise only → bank_transfer (supports non-Wise recipients), wise email, alipay (CNY)
 * - PayPal only → paypal
 * - Both PayPal and Wise → paypal, bank_transfer, wise, alipay
 * - Neither enabled (manual-only mode) → all methods remain available
 */
export function availablePayeeMethods(enabled: EnabledPayoutProviders): readonly PayeeMethod[] {
  if (enabled.paypal && enabled.wise) {
    return ["paypal", "bank_transfer", "wise", "alipay"];
  }
  if (enabled.paypal) {
    return ["paypal"];
  }
  if (enabled.wise) {
    return ["bank_transfer", "wise", "alipay"];
  }
  return PAYEE_METHODS;
}

/** Which execution channel handles a given partner payout method under the current provider config. */
export function providerForPayeeMethod(
  method: PayeeMethod | null,
  enabled: EnabledPayoutProviders,
): "paypal" | "wise" | "manual" {
  if (method === "paypal" && enabled.paypal) return "paypal";
  if ((method === "wise" || method === "bank_transfer" || method === "alipay") && enabled.wise) {
    return "wise";
  }
  return "manual";
}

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
  /** Handed off; confirmation arrives later (e.g. webhook or sync poll). */
  | { payoutId: string; status: "submitted"; reference: string | null }
  | { payoutId: string; status: "failed"; error: string };

export interface PayoutAdapter {
  readonly name: PayoutAdapterName;
  execute(payouts: readonly PayoutInstruction[]): Promise<PayoutExecutionResult[]>;
}
