/**
 * How partners can be paid. The core never holds funds: a payout is paid by hand (CSV export,
 * then marked paid) or through an API channel (PayPal Payouts, Wise Business, …) the owner
 * connected with their own account. The channels themselves are defined by the app; the rules
 * for which payee methods they cover live here.
 */

export const PAYEE_METHODS = ["paypal", "wise", "bank_transfer", "alipay", "other"] as const;
export type PayeeMethod = (typeof PAYEE_METHODS)[number];

/** An API payout channel and the payee methods it pays, in the order partners see them. */
export type PayoutChannel<Id extends string = string> = {
  readonly id: Id;
  readonly payeeMethods: readonly PayeeMethod[];
};

/**
 * Payee methods a partner can choose from: those the enabled channels pay, in channel order.
 * With no channel enabled (manual payouts only), every method stays available.
 */
export function availablePayeeMethods(enabled: readonly PayoutChannel[]): readonly PayeeMethod[] {
  if (enabled.length === 0) return PAYEE_METHODS;
  const methods: PayeeMethod[] = [];
  for (const channel of enabled) {
    for (const method of channel.payeeMethods) {
      if (!methods.includes(method)) methods.push(method);
    }
  }
  return methods;
}

/** Which enabled channel pays a partner's payee method; anything else is paid by hand. */
export function providerForPayeeMethod<Id extends string>(
  method: PayeeMethod | null,
  enabled: readonly PayoutChannel<Id>[],
): Id | "manual" {
  if (!method) return "manual";
  return enabled.find((channel) => channel.payeeMethods.includes(method))?.id ?? "manual";
}
