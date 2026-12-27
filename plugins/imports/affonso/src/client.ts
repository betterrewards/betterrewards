import { ImportSourceError, type ImportSourceAccess } from "@betterrewards/core";

// Affonso's REST API (https://docs.affonso.io/api/introduction.md): only the calls an import
// reads, and only the fields it uses. Everything about HTTP stays in this file: the key, pages,
// rate limits and error answers.

const API = "https://api.affonso.io/v1";
export const AFFONSO_PERMISSIONS = ["read:affiliates", "read:referrals", "read:program"] as const;

const AFFILIATES_PER_PAGE = 200;
const REFERRALS_PER_PAGE = 100;
/** Per list. Affonso counts everyone who only signed up as a referral, so this is generous. */
const MAX_ITEMS = 30_000;
const TIMEOUT_MS = 20_000;
const MAX_TRIES = 4;
const MAX_WAIT_SECONDS = 60;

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
  error?: { code?: unknown } | null;
};

const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

const unexpected = () =>
  new ImportSourceError("unavailable", "Affonso answered in a way we do not understand");

function refusal(status: number, code: unknown): ImportSourceError {
  if (code === "INSUFFICIENT_PERMISSIONS") {
    return new ImportSourceError(
      "missing_permission",
      `This Affonso API key may not read everything we need. Create one with ${AFFONSO_PERMISSIONS.join(", ")}.`,
    );
  }
  if (code === "ACCOUNT_BANNED") {
    return new ImportSourceError(
      "invalid_key",
      "Affonso has suspended the account of this API key",
    );
  }
  if (status === 401 || status === 403) {
    return new ImportSourceError("invalid_key", "Affonso does not accept this API key");
  }
  return new ImportSourceError("unavailable", `Affonso answered with an error (${status})`);
}

/** One GET. Waits as long as Affonso asks when it is too fast, and tries again after an outage. */
async function get(
  access: ImportSourceAccess,
  path: string,
  query: Record<string, string> = {},
): Promise<Answer> {
  const url = new URL(`${API}${path}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  for (let attempt = 1; ; attempt++) {
    const last = attempt === MAX_TRIES;
    let response: Response;
    let body: Answer | null;
    try {
      response = await access.fetch(url.href, {
        headers: { accept: "application/json", authorization: `Bearer ${access.apiKey}` },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const json: unknown = await response.json().catch(() => null);
      body = typeof json === "object" ? json : null;
    } catch {
      if (last) throw new ImportSourceError("unavailable", "Affonso did not answer");
      await wait(attempt);
      continue;
    }
    if (response.ok) {
      if (!body) throw unexpected();
      return body;
    }
    if (response.status === 429) {
      if (last) {
        throw new ImportSourceError(
          "rate_limited",
          "Affonso is limiting how fast we may read. Try again in a few minutes.",
        );
      }
      const asked = Number(response.headers.get("retry-after"));
      await wait(asked > 0 ? Math.min(asked, MAX_WAIT_SECONDS) : 10);
      continue;
    }
    if (response.status < 500 || last) throw refusal(response.status, body?.error?.code);
    await wait(attempt);
  }
}

// The fields are typed as documented; `rows.ts` still reads each one as if it might be missing.
function listOf<T extends object>(answer: Answer): T[] {
  if (!Array.isArray(answer.data)) throw unexpected();
  return answer.data.filter((item): item is T => typeof item === "object" && item !== null);
}

function addTo<T>(all: T[], page: T[], what: string): void {
  all.push(...page);
  if (all.length > MAX_ITEMS) {
    throw new ImportSourceError(
      "too_large",
      `This Affonso program has more than ${MAX_ITEMS} ${what}, too many to read in one go`,
    );
  }
}

async function readAffiliates(access: ImportSourceAccess): Promise<AffonsoAffiliate[]> {
  const all: AffonsoAffiliate[] = [];
  for (let page = 1; ; page++) {
    const answer = await get(access, "/affiliates", {
      page: String(page),
      limit: String(AFFILIATES_PER_PAGE),
      // Oldest first: someone who joins while we read lands on the last page, not on this one.
      sort: "createdAt:asc",
      expand: "promoCodes,commissionOverrides",
    });
    const items = listOf<AffonsoAffiliate>(answer);
    addTo(all, items, "affiliates");
    if (answer.pagination?.hasNextPage !== true || items.length === 0) return all;
  }
}

async function readReferrals(access: ImportSourceAccess): Promise<AffonsoReferral[]> {
  const all: AffonsoReferral[] = [];
  for (let after: string | null = null; ;) {
    const answer: Answer = await get(access, "/referrals", {
      limit: String(REFERRALS_PER_PAGE),
      // Oldest first, so when a customer is listed twice the first referral is the one that counts.
      order: "asc",
      ...(after ? { starting_after: after } : {}),
    });
    const items = listOf<AffonsoReferral>(answer);
    addTo(all, items, "referrals");
    if (answer.has_more !== true) return all;
    const next = items.at(-1)?.id;
    // Without a new cursor the rest cannot be read, and part of the customers is not an import.
    if (!next || next === after) throw unexpected();
    after = next;
  }
}

async function readReferralParameters(access: ImportSourceAccess): Promise<string[]> {
  const { data } = await get(access, "/program/tracking");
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
  const affiliates = await readAffiliates(access);
  const groups = listOf<AffonsoGroup>(await get(access, "/program/groups"));
  const referralParameters = await readReferralParameters(access);
  const referrals = await readReferrals(access);
  return { affiliates, referrals, groups, referralParameters };
}
