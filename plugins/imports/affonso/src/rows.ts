import type { ImportRow, ImportSourceData, ImportTable } from "@betterrewards/core";
import type { AffonsoCommission, AffonsoData, AffonsoReferral } from "./client";

// Affonso's data as standard rows. Pure: no network, and no decision about a row beyond whether
// there is anything to bring over. What cannot be carried over as it is stays in its cell as
// written here, so the import reports that row instead of quietly importing something else.

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The headings are the ones of the CSV format: skipped rows can be corrected and uploaded. */
function table<F extends string>(
  columns: readonly (readonly [field: F, heading: string])[],
  items: readonly Partial<Record<F, string>>[],
): ImportTable<F> {
  return {
    headers: columns.map(([, heading]) => heading),
    rows: items.map((item, index): ImportRow<F> => {
      const values: Partial<Record<F, string>> = {};
      for (const [field] of columns) if (item[field]) values[field] = item[field];
      return { line: index + 1, cells: columns.map(([field]) => item[field] ?? ""), values };
    }),
    errors: [],
  };
}

/**
 * A commission of their own. Only a percentage of every sale has the same meaning on both sides:
 * Affonso's amounts come without a currency, and we have no terms per product. The rest is put
 * in words, which the import refuses.
 */
function commissionCell(overrides: readonly AffonsoCommission[]): string {
  return overrides
    .map((commission) => {
      const rate = commission.is_percentage
        ? `${commission.amount}%`
        : `${commission.amount} fixed`;
      const type = text(commission.incentive_type).toLowerCase() || "commission";
      const appliesTo = text(commission.apply_to).toLowerCase() || "all_plans";
      if (type !== "commission") return `${rate} (${type})`;
      if (appliesTo !== "all_plans") return `${rate} on some products`;
      return commission.variable_commission ? `${rate} (variable)` : rate;
    })
    .join(" + ");
}

/** Whether the referral ever paid; a lead or a trial has not yet. */
const hasPaid = ({ status }: AffonsoReferral) => !["lead", "trialing"].includes(status);

export function toStandardRows(data: AffonsoData): ImportSourceData {
  // Everyone is in Affonso's default group unless put elsewhere: here, that is no group.
  const groupNames = new Map(
    data.groups.filter((group) => !group.is_default).map(({ id, name }) => [id, text(name)]),
  );
  const approved = data.affiliates.filter(
    (affiliate) => text(affiliate.partnership_status).toUpperCase() === "APPROVED",
  );
  const emails = new Map(data.affiliates.map(({ id, email }) => [id, text(email)]));

  // Nobody pays for a referral Affonso rejected, and one that has neither paid nor has a
  // customer id cannot be recognised when it does pay.
  const customers = data.referrals.filter(
    (referral) =>
      referral.status !== "rejected" && (hasPaid(referral) || text(referral.customer_id)),
  );

  return {
    partners: table(
      [
        ["name", "name"],
        ["email", "email"],
        ["codes", "codes"],
        ["group", "group"],
        ["commission", "commission"],
        ["discountCodes", "discount_codes"],
      ],
      approved.map((affiliate) => ({
        name: text(affiliate.name),
        email: text(affiliate.email),
        codes: text(affiliate.tracking_id),
        group: groupNames.get(affiliate.group_id ?? "") ?? "",
        commission: commissionCell(affiliate.commissionOverrides ?? []),
        discountCodes: (affiliate.promoCodes ?? [])
          .map(({ code }) => text(code))
          .filter(Boolean)
          .join("|"),
      })),
    ),
    customers: table(
      [
        ["customerId", "customer_id"],
        ["partnerEmail", "partner_email"],
        ["firstPaymentDate", "first_payment_date"],
      ],
      customers.map((referral) => ({
        customerId: text(referral.customer_id),
        partnerEmail: emails.get(referral.affiliate_id) ?? "",
        firstPaymentDate: hasPaid(referral) ? text(referral.converted_at) : "",
      })),
    ),
    leftOut: {
      partners: data.affiliates.length - approved.length,
      customers: data.referrals.length - customers.length,
    },
    linkParams: data.referralParameters,
  };
}
