import {
  importApi,
  ImportSourceError,
  type ImportApi,
  type ImportSourceAccess,
} from "@betterrewards/core";

// Affonso's REST API (https://docs.affonso.io/api/introduction.md): only the calls an import
// reads, and only the fields it uses.

export const AFFONSO_PERMISSIONS = ["read:affiliates", "read:referrals", "read:program"] as const;

const AFFILIATES_PER_PAGE = 200;
const REFERRALS_PER_PAGE = 100;

/** `GET /affiliates?expand=promoCodes,commissionOverrides`, by page. */
export type AffonsoAffiliate = {
  id: string;
  name: string | null;
  email: string | null;
  tracking_id: string | null;
  partnership_status: string | null;
  group_id: string | null;
  promoCodes?: { code: string }[] | null;
  commissionOverrides?: AffonsoCommission[] | null;
};

export type AffonsoCommission = {
  incentive_type?: string | null;
  amount: number;
  is_percentage: boolean;
  /** `all_plans` (also written `ALL_PLANS`), or the products in `product_ids`. */
  apply_to?: string | null;
  variable_commission?: boolean | null;
};

/** `GET /referrals`, by cursor. */
export type AffonsoReferral = {
  id: string;
  affiliate_id: string;
  customer_id: string | null;
  /** `lead`, `trialing`, `customer`, `active`, `canceled` or `rejected`. */
  status: string;
  /** Set as soon as the status is no longer `lead`, so for a trial it is not a payment. */
  converted_at: string | null;
};

/** `GET /program/groups`. */
export type AffonsoGroup = { id: string; name: string; is_default: boolean };

export type AffonsoData = {
  affiliates: AffonsoAffiliate[];
  referrals: AffonsoReferral[];
  groups: AffonsoGroup[];
  /** The query parameters its links use, the default one first. */
  referralParameters: string[];
};

type Answer = {
  data?: unknown;
  has_more?: unknown;
  pagination?: { hasNextPage?: unknown } | null;
};

function refusal(_status: number, body: object | null): ImportSourceError | null {
  const { error }: { error?: { code?: unknown } | null } = body ?? {};
  if (error?.code === "INSUFFICIENT_PERMISSIONS") {
    return new ImportSourceError(
      "missing_permission",
      `This Affonso API key may not read everything we need. Create one with ${AFFONSO_PERMISSIONS.join(", ")}.`,
    );
  }
  if (error?.code === "ACCOUNT_BANNED") {
    return new ImportSourceError(
      "invalid_key",
      "Affonso has suspended the account of this API key",
    );
  }
  return null;
}

const readAffiliates = (api: ImportApi) =>
  api.all("affiliates", async (cursor) => {
    const page = Number(cursor ?? 1);
    const answer: Answer = await api.get("/affiliates", {
      page: String(page),
      limit: String(AFFILIATES_PER_PAGE),
      // Oldest first: someone who joins while we read lands on the last page, not on this one.
      sort: "createdAt:asc",
      expand: "promoCodes,commissionOverrides",
    });
    const items = api.items<AffonsoAffiliate>(answer.data);
    const more = answer.pagination?.hasNextPage === true && items.length > 0;
    return { items, next: more ? String(page + 1) : null };
  });

const readReferrals = (api: ImportApi) =>
  api.all("referrals", async (cursor) => {
    const answer: Answer = await api.get("/referrals", {
      limit: String(REFERRALS_PER_PAGE),
      // Oldest first, so when a customer is listed twice the first referral is the one that counts.
      order: "asc",
      ...(cursor ? { starting_after: cursor } : {}),
    });
    const items = api.items<AffonsoReferral>(answer.data);
    return { items, next: answer.has_more === true ? items.at(-1)?.id : null };
  });

async function readReferralParameters(api: ImportApi): Promise<string[]> {
  const { data }: Answer = await api.get("/program/tracking");
  if (typeof data !== "object" || data === null) return [];
  const found: unknown[] = [];
  if ("default_referral_parameter" in data) found.push(data.default_referral_parameter);
  if ("enabled_referral_parameters" in data && Array.isArray(data.enabled_referral_parameters)) {
    found.push(...data.enabled_referral_parameters);
  }
  const names = found.filter((name): name is string => typeof name === "string" && name !== "");
  return [...new Set(names)];
}

/** Reads one after another: the smallest Affonso plan allows ten requests a second. */
export async function readAffonso(access: ImportSourceAccess): Promise<AffonsoData> {
  const api = importApi(access, {
    name: "Affonso",
    url: "https://api.affonso.io/v1",
    authorization: `Bearer ${access.apiKey}`,
    refusal,
  });
  const affiliates = await readAffiliates(api);
  const { data: groups }: Answer = await api.get("/program/groups");
  const referralParameters = await readReferralParameters(api);
  const referrals = await readReferrals(api);
  return { affiliates, referrals, groups: api.items<AffonsoGroup>(groups), referralParameters };
}
