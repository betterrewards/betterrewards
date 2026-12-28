import {
  importCodeCells,
  importTable,
  importText as text,
  type ImportSourceData,
} from "@betterrewards/core";
import type { RewardfulAffiliate, RewardfulData, RewardfulReferral } from "./client";

// Rewardful's data as standard rows. Pure: no network, and no decision about a row beyond whether
// there is anything to bring over.

/** The payment provider's id. `customer.id` is that of every provider, `stripe_…` of one. */
const customerId = (referral: RewardfulReferral) =>
  text(referral.stripe_customer_id) || text(referral.customer?.id);

/**
 * The query parameters that carry the code in the links (`via` in `?via=ada`). A campaign can put
 * it after a `#` instead; no parameter makes those links work here, so they add none.
 */
function linkParams(affiliates: readonly RewardfulAffiliate[]): string[] {
  const names = new Set<string>();
  for (const { url, token } of affiliates.flatMap(({ links }) => links ?? [])) {
    const code = text(token).toLowerCase();
    if (!code || !URL.canParse(text(url))) continue;
    for (const [name, value] of new URL(text(url)).searchParams) {
      if (value.toLowerCase() === code) names.add(name);
    }
  }
  return [...names];
}

export function toStandardRows(data: RewardfulData): ImportSourceData {
  // A campaign is what decides an affiliate's terms, as a group does here. The default one is
  // the program itself: no group.
  const groupNames = new Map(
    data.campaigns.filter((campaign) => !campaign.default).map(({ id, name }) => [id, text(name)]),
  );
  const codes = importCodeCells(
    data.affiliates.flatMap(({ id, links }) => (links ?? []).map(({ token }) => [id, token])),
  );
  const discountCodes = importCodeCells(
    data.coupons
      .filter(({ archived }) => archived !== true)
      .map((coupon) => [coupon.affiliate_id, coupon.token]),
  );
  const active = data.affiliates.filter(({ state }) => state === "active");

  // The merchant stopped commissions for a deactivated referral, and one that has neither paid
  // nor has a customer id cannot be recognised when it does pay.
  const customers = data.referrals.filter(
    (referral) =>
      !referral.deactivated_at && (referral.became_conversion_at || customerId(referral)),
  );

  return {
    partners: importTable(
      [
        ["name", "name"],
        ["email", "email"],
        ["codes", "codes"],
        ["group", "group"],
        ["discountCodes", "discount_codes"],
      ],
      active.map((affiliate) => ({
        name: `${text(affiliate.first_name)} ${text(affiliate.last_name)}`.trim(),
        email: text(affiliate.email),
        codes: codes.get(affiliate.id) ?? "",
        group: groupNames.get(affiliate.campaign?.id ?? "") ?? "",
        discountCodes: discountCodes.get(affiliate.id) ?? "",
      })),
    ),
    customers: importTable(
      [
        ["customerId", "customer_id"],
        ["partnerEmail", "partner_email"],
        ["firstPaymentDate", "first_payment_date"],
      ],
      customers.map((referral) => ({
        customerId: customerId(referral),
        partnerEmail: text(referral.affiliate?.email),
        firstPaymentDate: text(referral.became_conversion_at),
      })),
    ),
    leftOut: {
      partners: data.affiliates.length - active.length,
      customers: data.referrals.length - customers.length,
    },
    linkParams: linkParams(active),
  };
}
