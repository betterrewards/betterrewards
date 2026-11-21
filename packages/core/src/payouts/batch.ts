import { normalizeCurrency } from "../shared/currency";

export type PayableEntry = { id: string; partnerId: string; currency: string; amount: number };

export type PlannedPayout = {
  partnerId: string;
  currency: string;
  amount: number;
  entryIds: string[];
};

export type CarriedOverBalance = {
  partnerId: string;
  currency: string;
  amount: number;
  reason: "below_minimum" | "non_positive";
};

/**
 * Groups approved, not-yet-paid entries into one payout per partner and currency.
 * Reversals (negative) are netted. Balances below the currency's minimum, or not positive,
 * stay approved and are carried into a later batch. No currency conversion ever happens.
 */
export function buildPayoutBatch(input: {
  entries: readonly PayableEntry[];
  /** Minimum payout per lowercase currency, in minor units. Missing = no minimum. */
  minimumByCurrency: Readonly<Record<string, number>>;
}): { payouts: PlannedPayout[]; carriedOver: CarriedOverBalance[] } {
  const groups = new Map<string, PlannedPayout>();
  for (const entry of input.entries) {
    const currency = normalizeCurrency(entry.currency);
    const key = `${entry.partnerId}\u0000${currency}`;
    const group = groups.get(key) ?? {
      partnerId: entry.partnerId,
      currency,
      amount: 0,
      entryIds: [],
    };
    group.amount += entry.amount;
    group.entryIds.push(entry.id);
    groups.set(key, group);
  }

  const sorted = [...groups.values()].toSorted(
    (a, b) => a.partnerId.localeCompare(b.partnerId) || a.currency.localeCompare(b.currency),
  );

  const payouts: PlannedPayout[] = [];
  const carriedOver: CarriedOverBalance[] = [];
  for (const group of sorted) {
    const minimum = input.minimumByCurrency[group.currency] ?? 0;
    if (group.amount <= 0) {
      carriedOver.push({ ...pick(group), reason: "non_positive" });
    } else if (group.amount < minimum) {
      carriedOver.push({ ...pick(group), reason: "below_minimum" });
    } else {
      payouts.push(group);
    }
  }
  return { payouts, carriedOver };
}

const pick = (group: PlannedPayout) => ({
  partnerId: group.partnerId,
  currency: group.currency,
  amount: group.amount,
});
