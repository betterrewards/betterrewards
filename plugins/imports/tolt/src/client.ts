import { importApi, type ImportApi, type ImportSourceAccess } from "@betterrewards/core";

// Tolt's REST API, version 2 (https://docs.tolt.com/api-reference/introduction): only the calls
// an import reads, and only the fields it uses.

const PER_PAGE = "100";

/** `GET /partners`. A partner belongs to one program. */
export type ToltPartner = {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  display_name?: string | null;
  company_name?: string | null;
  /** The merchant's own id for the partner. */
  external_id: string | null;
  /** `active`, `pending`, `rejected` or `suspended`. */
  status: string | null;
  group_id: string | null;
  program_id: string | null;
};

/** `GET /links`: `sam` as the value of `ref` is `?ref=sam`. Links of campaigns are not listed. */
export type ToltLink = {
  id: string;
  value: string | null;
  param: string | null;
  partner_id: string | null;
};

/** `GET /promotion-codes`. One of a whole group or program has no partner. */
export type ToltPromotionCode = {
  id: string;
  code: string | null;
  active: boolean | null;
  partner_id: string | null;
};

/** `GET /groups`. */
export type ToltGroup = { id: string; name: string | null; is_default: boolean | null };

/** `GET /flows`: a rule that pays commissions. Tolt does not document what an override holds. */
export type ToltFlow = {
  id: string;
  active: boolean | null;
  partner_overrides?: unknown;
  link_overrides?: unknown;
};

/** `GET /customers`. */
export type ToltCustomer = {
  /** Tolt's own id. It starts with `cus_` like one of Stripe's, and is not one. */
  id: string;
  /** The id in the payment provider, which Tolt recognises payments by; or the merchant's own. */
  customer_id: string | null;
  /** `lead`, `trialing`, `active`, `canceled` or `suspended`. */
  status: string | null;
  partner_id: string | null;
  /** When they became a paying customer. */
  active_at: string | null;
};

export type ToltData = {
  partners: ToltPartner[];
  links: ToltLink[];
  promotionCodes: ToltPromotionCode[];
  groups: ToltGroup[];
  flows: ToltFlow[];
  /** Oldest first. */
  customers: ToltCustomer[];
};

type Answer = { data?: unknown; has_more?: unknown; next_cursor?: unknown };

const list = <T extends { id: string }>(api: ImportApi, what: string, path: string) =>
  api.all<T>(what, async (cursor) => {
    const answer: Answer = await api.get(path, {
      limit: PER_PAGE,
      // Oldest first: whoever joins while we read lands on the last page, not on this one.
      order: "asc",
      ...(cursor ? { starting_after: cursor } : {}),
    });
    const next = typeof answer.next_cursor === "string" ? answer.next_cursor : undefined;
    return { items: api.items<T>(answer.data), next: answer.has_more === true ? next : null };
  });

export async function readTolt(access: ImportSourceAccess): Promise<ToltData> {
  const api = importApi(access, {
    name: "Tolt",
    url: "https://platform.tolt.com/v2",
    authorization: `Bearer ${access.apiKey}`,
  });
  return {
    partners: await list<ToltPartner>(api, "partners", "/partners"),
    links: await list<ToltLink>(api, "links", "/links"),
    promotionCodes: await list<ToltPromotionCode>(api, "promotion codes", "/promotion-codes"),
    groups: await list<ToltGroup>(api, "groups", "/groups"),
    flows: await list<ToltFlow>(api, "flows", "/flows"),
    customers: await list<ToltCustomer>(api, "customers", "/customers"),
  };
}
