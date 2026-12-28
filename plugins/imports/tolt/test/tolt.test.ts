import { describe, expect, it } from "vitest";
import type { ToltCustomer, ToltData, ToltFlow, ToltLink, ToltPartner } from "../src/client";
import { tolt } from "../src/index";
import { toStandardRows } from "../src/rows";

// The answers follow the examples on docs.tolt.com. Waiting, retries and refusals are core's
// (import-api.test.ts).

const partner = (overrides: Partial<ToltPartner> = {}): ToltPartner => ({
  id: "part_ada",
  email: "ada@example.com",
  first_name: "Ada",
  last_name: "Example",
  external_id: null,
  status: "active",
  group_id: "grp_default",
  program_id: "prg_1",
  ...overrides,
});
const link = (overrides: Partial<ToltLink> = {}): ToltLink => ({
  id: "lnk_ada",
  value: "ada",
  param: "ref",
  partner_id: "part_ada",
  ...overrides,
});
const customer = (overrides: Partial<ToltCustomer> = {}): ToltCustomer => ({
  id: "cus_ToltsOwnId",
  customer_id: "cus_1",
  status: "active",
  partner_id: "part_ada",
  active_at: "2026-01-20T15:30:00Z",
  ...overrides,
});
const flow = (overrides: Partial<ToltFlow> = {}): ToltFlow => ({
  id: "flw_1",
  active: true,
  partner_overrides: [],
  link_overrides: [],
  ...overrides,
});
const groups = [
  { id: "grp_default", name: "Default", is_default: true },
  { id: "grp_vip", name: "VIP", is_default: false },
];
const data = (overrides: Partial<ToltData> = {}): ToltData => ({
  partners: [partner()],
  links: [link()],
  promotionCodes: [],
  groups,
  flows: [flow()],
  customers: [],
  ...overrides,
});

describe("Tolt data as standard rows", () => {
  it("turns a partner into a row with links, group, external id and promotion codes", () => {
    const code = { id: "promo_1", code: "ADA20", active: true, partner_id: "part_ada" };
    const { partners } = toStandardRows(
      data({
        partners: [partner({ group_id: "grp_vip", external_id: "user_1" })],
        links: [link(), link({ id: "lnk_2", value: "ada-video" })],
        promotionCodes: [
          code,
          { ...code, id: "promo_2", code: "OLD", active: false },
          { ...code, id: "promo_3", code: "EVERYONE", partner_id: null },
        ],
      }),
    );
    expect(partners.headers).toEqual([
      "name",
      "email",
      "codes",
      "external_id",
      "group",
      "commission",
      "discount_codes",
    ]);
    expect(partners.rows.map(({ cells }) => cells)).toEqual([
      ["Ada Example", "ada@example.com", "ada|ada-video", "user_1", "VIP", "", "ADA20"],
    ]);
  });

  it("puts nobody in a group for being in Tolt's default one, and finds a name", () => {
    const nameless = { first_name: null, last_name: null };
    const { partners } = toStandardRows(
      data({
        partners: [
          partner(),
          partner({ id: "part_2", ...nameless, display_name: "Studio" }),
          partner({ id: "part_3", ...nameless, display_name: null, company_name: "Company" }),
        ],
      }),
    );
    expect(partners.rows[0]?.values).not.toHaveProperty("group");
    expect(partners.rows.map(({ values }) => values.name)).toEqual([
      "Ada Example",
      "Studio",
      "Company",
    ]);
  });

  it("brings over active partners only, with the parameters of their links", () => {
    const { partners, leftOut, linkParams } = toStandardRows(
      data({
        partners: [
          partner(),
          ...["pending", "rejected", "suspended"].map((status) =>
            partner({ id: `part_${status}`, status, program_id: "prg_other" }),
          ),
        ],
        links: [
          link(),
          link({ id: "lnk_2", param: "via" }),
          link({ id: "lnk_3", param: "old", partner_id: "part_suspended" }),
        ],
      }),
    );
    expect(partners.rows).toHaveLength(1);
    expect(leftOut.partners).toBe(3);
    expect(linkParams).toEqual(["ref", "via"]);
  });

  it.each([
    [flow({ partner_overrides: [{ partner_id: "part_ada", value: 40 }] }), true],
    [flow({ partner_overrides: { part_ada: { type: "percentage", value: 40 } } }), true],
    [flow({ link_overrides: [{ link: { id: "lnk_ada" }, value: 10 }] }), true],
    [flow({ partner_overrides: [{ partner_id: "part_grace", value: 40 }] }), false],
    [flow({ partner_overrides: null, link_overrides: undefined }), false],
    [flow({ active: false, partner_overrides: [{ partner_id: "part_ada" }] }), false],
  ])("says who has terms of their own without guessing them: %#", (one, own) => {
    const { partners } = toStandardRows(data({ flows: [one] }));
    expect(partners.rows[0]?.values.commission).toBe(own ? "override in Tolt" : undefined);
  });

  it("knows customers by the payment provider's id, never by Tolt's own", () => {
    const { customers, leftOut } = toStandardRows(
      data({
        customers: [
          customer(),
          customer({ customer_id: "cus_2", status: "trialing", active_at: null }),
          customer({ customer_id: "cus_3", status: "canceled", partner_id: "part_gone" }),
          customer({ customer_id: null, status: "lead", active_at: null }),
          customer({ customer_id: null, status: "canceled", active_at: null }),
          // Paid, but unknown to the payment provider: a row, so the import reports it.
          customer({ customer_id: null }),
        ],
      }),
    );
    expect(customers.headers).toEqual(["customer_id", "partner_email", "first_payment_date"]);
    expect(customers.rows.map(({ cells }) => cells)).toEqual([
      ["cus_1", "ada@example.com", "2026-01-20T15:30:00Z"],
      ["cus_2", "ada@example.com", ""],
      ["cus_3", "", "2026-01-20T15:30:00Z"],
      ["", "ada@example.com", "2026-01-20T15:30:00Z"],
    ]);
    expect(leftOut.customers).toBe(2);
  });

  it("does not mix the partners of several programs", () => {
    const two = data({ partners: [partner(), partner({ id: "part_2", program_id: "prg_2" })] });
    expect(() => toStandardRows(two)).toThrow(
      expect.objectContaining({ code: "several_programs" }),
    );
  });
});

describe("reading Tolt's API", () => {
  const calls: { path: string; query: Record<string, string>; authorization: string | null }[] = [];
  const read = (lists: Record<string, object[][]>, cursors = true) => {
    calls.length = 0;
    const fake: typeof fetch = async (input, init) => {
      const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
      const path = pathname.replace("/v2", "");
      calls.push({
        path,
        query: Object.fromEntries(searchParams),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const pages = lists[path] ?? [[]];
      const page = Number(searchParams.get("starting_after")?.replace("cur_", "") ?? 0);
      return Response.json({
        success: true,
        data: pages[page],
        has_more: page + 1 < pages.length,
        next_cursor: cursors ? `cur_${page + 1}` : null,
      });
    };
    return tolt.read({ apiKey: "tolt_key", fetch: fake });
  };

  it("reads every page of every list with the key it was given", async () => {
    const result = await read({
      "/partners": [[partner()], [partner({ id: "part_grace", email: "grace@example.com" })]],
      "/links": [[link()]],
      "/promotion-codes": [
        [{ id: "promo_1", code: "GRACE", active: true, partner_id: "part_grace" }],
      ],
      "/groups": [groups],
      "/flows": [[flow({ partner_overrides: ["part_grace"] })]],
      "/customers": [
        [customer()],
        [customer({ id: "cus_ToltsOther", customer_id: "cus_2", partner_id: "part_grace" })],
      ],
    });
    expect(result.partners.rows.map(({ cells }) => cells)).toEqual([
      ["Ada Example", "ada@example.com", "ada", "", "", "", ""],
      ["Ada Example", "grace@example.com", "", "", "", "override in Tolt", "GRACE"],
    ]);
    expect(result.customers.rows.map(({ values }) => values.partnerEmail)).toEqual([
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(calls.filter(({ path }) => path === "/customers").map(({ query }) => query)).toEqual([
      { limit: "100", order: "asc" },
      { limit: "100", order: "asc", starting_after: "cur_1" },
    ]);
    expect(new Set(calls.map(({ authorization }) => authorization))).toEqual(
      new Set(["Bearer tolt_key"]),
    );
  });

  it("never takes part of the customers for all of them", async () => {
    await expect(read({ "/customers": [[customer()], []] }, false)).rejects.toMatchObject({
      code: "unavailable",
    });
  });
});
