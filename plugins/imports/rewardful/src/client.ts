import { importApi, type ImportApi, type ImportSourceAccess } from "@betterrewards/core";

// Rewardful's REST API (https://developers.rewardful.com/rest-api/overview): only the calls an
// import reads, and only the fields it uses.

const PER_PAGE = "100";

/** `GET /affiliates?expand[]=campaign&expand[]=links`. */
export type RewardfulAffiliate = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  /** `active`, `disabled` or `suspicious`. */
  state: string | null;
  campaign?: { id: string } | null;
  links?: { url: string | null; token: string | null }[] | null;
};

/** `GET /affiliate_coupons`. */
export type RewardfulCoupon = {
  id: string;
  affiliate_id: string;
  token: string | null;
  archived?: boolean | null;
};

/** `GET /campaigns`. */
export type RewardfulCampaign = { id: string; name: string | null; default: boolean | null };

/** `GET /referrals?expand[]=affiliate`, without the visitors who never signed up. */
export type RewardfulReferral = {
  id: string;
  /** Not only Stripe's customers; `stripe_customer_id` is set for those. */
  customer: { id: string | null } | null;
  stripe_customer_id: string | null;
  affiliate?: { email: string | null } | null;
  /** When they first paid. */
  became_conversion_at: string | null;
  /** Set when the merchant stopped commissions for this customer. */
  deactivated_at: string | null;
};

export type RewardfulData = {
  affiliates: RewardfulAffiliate[];
  coupons: RewardfulCoupon[];
  campaigns: RewardfulCampaign[];
  /** Oldest first. */
  referrals: RewardfulReferral[];
};

type Answer = {
  data?: unknown;
  pagination?: { next_page?: unknown; total_count?: unknown } | null;
};

const list = <T extends { id: string }>(
  api: ImportApi,
  what: string,
  path: string,
  query: Record<string, string | string[]> = {},
) =>
  api.all<T>(what, async (cursor) => {
    const answer: Answer = await api.get(path, {
      ...query,
      page: cursor ?? "1",
      limit: PER_PAGE,
    });
    const { next_page: next, total_count: total } = answer.pagination ?? {};
    return {
      items: api.items<T>(answer.data),
      // Every list is documented as paged: one that does not say where it ends may have more.
      next: next === null ? null : typeof next === "number" ? String(next) : undefined,
      ...(typeof total === "number" && { total }),
    };
  });

/** Reads one after another: Rewardful allows 45 requests in 30 seconds. */
export async function readRewardful(access: ImportSourceAccess): Promise<RewardfulData> {
  const api = importApi(access, {
    name: "Rewardful",
    url: "https://api.getrewardful.com/v1",
    // The secret is the user name, without a password.
    authorization: `Basic ${btoa(`${access.apiKey}:`)}`,
  });
  const affiliates = await list<RewardfulAffiliate>(api, "affiliates", "/affiliates", {
    "expand[]": ["campaign", "links"],
  });
  const campaigns = await list<RewardfulCampaign>(api, "campaigns", "/campaigns");
  const coupons = await list<RewardfulCoupon>(api, "coupons", "/affiliate_coupons");
  const referrals = await list<RewardfulReferral>(api, "referrals", "/referrals", {
    "conversion_state[]": ["lead", "conversion"],
    "expand[]": ["affiliate"],
  });
  // Rewardful lists the newest first. When a customer is listed twice, the first referral counts.
  return { affiliates, campaigns, coupons, referrals: referrals.toReversed() };
}
