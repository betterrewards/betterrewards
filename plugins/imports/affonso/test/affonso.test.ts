import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AffonsoAffiliate, AffonsoData, AffonsoReferral } from "../src/client";
import { affonso } from "../src/index";
import { toStandardRows } from "../src/rows";

// The answers follow the examples on docs.affonso.io.

const affiliate = (overrides: Partial<AffonsoAffiliate> = {}): AffonsoAffiliate => ({
  id: "aff_ada",
  name: "Ada Example",
  email: "ada@example.com",
  tracking_id: "ADA123",
  partnership_status: "APPROVED",
  group_id: null,
  ...overrides,
});
const referral = (overrides: Partial<AffonsoReferral> = {}): AffonsoReferral => ({
  id: "ref_1",
  affiliate_id: "aff_ada",
  customer_id: "cus_1",
  status: "active",
  converted_at: "2024-01-20T15:30:00Z",
  ...overrides,
});
const data = (overrides: Partial<AffonsoData> = {}): AffonsoData => ({
  affiliates: [affiliate()],
  referrals: [],
  groups: [],
  referralParameters: [],
  ...overrides,
});
const override = (overrides = {}) => ({
  incentive_type: "commission",
  amount: 15,
  is_percentage: true,
  apply_to: "all_plans",
  variable_commission: false,
  ...overrides,
});

describe("Affonso data as standard rows", () => {
  it("turns an affiliate into a partner row with links, group, terms and discount codes", () => {
    const { partners } = toStandardRows(
      data({
        affiliates: [
          affiliate({
            group_id: "grp_vip",
            promoCodes: [{ code: "ADA25" }, { code: "ADA10" }],
            commissionOverrides: [override()],
          }),
        ],
        groups: [{ id: "grp_vip", name: "Premium Partners", is_default: false }],
      }),
    );
    expect(partners.rows).toEqual([
      {
        line: 1,
        cells: [
          "Ada Example",
          "ada@example.com",
          "ADA123",
          "Premium Partners",
          "15%",
          "ADA25|ADA10",
        ],
        values: {
          name: "Ada Example",
          email: "ada@example.com",
          codes: "ADA123",
          group: "Premium Partners",
          commission: "15%",
          discountCodes: "ADA25|ADA10",
        },
      },
    ]);
    expect(partners.headers).toEqual([
      "name",
      "email",
      "codes",
      "group",
      "commission",
      "discount_codes",
    ]);
  });

  it("puts nobody in a group for being in Affonso's default one", () => {
    const { partners } = toStandardRows(
      data({
        affiliates: [affiliate({ group_id: "grp_all" })],
        groups: [{ id: "grp_all", name: "Everyone", is_default: true }],
      }),
    );
    expect(partners.rows[0]?.values).not.toHaveProperty("group");
  });

  it("brings over approved affiliates only, and counts the others", () => {
    const { partners, leftOut } = toStandardRows(
      data({
        affiliates: [
          affiliate(),
          ...["PENDING", "REJECTED", null].map((status, i) =>
            affiliate({ id: `aff_${i}`, partnership_status: status }),
          ),
        ],
      }),
    );
    expect(partners.rows).toHaveLength(1);
    expect(leftOut.partners).toBe(3);
  });

  it.each([
    [[override({ apply_to: "ALL_PLANS", amount: 12.5 })], "12.5%"],
    // Never "15": that would be read as a percentage.
    [[override({ is_percentage: false })], "15 fixed"],
    [[override({ apply_to: "specific_products" })], "15% on some products"],
    [[override({ variable_commission: true })], "15% (variable)"],
    [[override({ incentive_type: "signup" })], "15% (signup)"],
    [[override(), override({ amount: 20 })], "15% + 20%"],
  ])("writes a commission as a rate only when it means the same here: %#", (overrides, cell) => {
    const { partners } = toStandardRows(
      data({ affiliates: [affiliate({ commissionOverrides: overrides })] }),
    );
    expect(partners.rows[0]?.values.commission).toBe(cell);
  });

  it("dates only customers who paid, and leaves out who never can be recognised", () => {
    const { customers, leftOut } = toStandardRows(
      data({
        referrals: [
          referral(),
          referral({ customer_id: "cus_2", status: "canceled" }),
          referral({ customer_id: "cus_3", status: "trialing" }),
          referral({ customer_id: "cus_4", status: "lead", converted_at: null }),
          referral({ customer_id: null, status: "lead", converted_at: null }),
          referral({ customer_id: "cus_5", status: "rejected" }),
          // Paid, but unknown to the payment provider: a row, so the import reports it.
          referral({ customer_id: null }),
        ],
      }),
    );
    expect(customers.headers).toEqual(["customer_id", "partner_email", "first_payment_date"]);
    expect(customers.rows.map(({ cells }) => cells)).toEqual([
      ["cus_1", "ada@example.com", "2024-01-20T15:30:00Z"],
      ["cus_2", "ada@example.com", "2024-01-20T15:30:00Z"],
      ["cus_3", "ada@example.com", ""],
      ["cus_4", "ada@example.com", ""],
      ["", "ada@example.com", "2024-01-20T15:30:00Z"],
    ]);
    expect(leftOut.customers).toBe(2);
  });
});

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;
const refused = (status: number, code: string): Reply => ({
  status,
  body: { success: false, error: { code, message: "No" } },
});

describe("reading Affonso's API", () => {
  const calls: { path: string; query: Record<string, string>; authorization: string | null }[] = [];
  /** Answers each path with its replies in turn; the last one repeats. */
  function api(replies: Record<string, Reply[]>): typeof fetch {
    const left = new Map(Object.entries(replies).map(([path, list]) => [path, [...list]]));
    return async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const path = url.pathname.replace("/v1", "");
      calls.push({
        path,
        query: Object.fromEntries(url.searchParams),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const queue = left.get(path) ?? [];
      const reply = queue.length > 1 ? queue.shift() : queue[0];
      if (!reply) throw new Error(`No reply for ${path}`);
      if (reply instanceof Error) throw reply;
      return Response.json(reply.body ?? {}, {
        status: reply.status ?? 200,
        headers: reply.headers ?? {},
      });
    };
  }

  const empty: Record<string, Reply[]> = {
    "/affiliates": [{ body: { data: [], pagination: { hasNextPage: false } } }],
    "/program/groups": [{ body: { data: [] } }],
    "/program/tracking": [
      {
        body: {
          data: {
            default_referral_parameter: "ref",
            enabled_referral_parameters: ["via", "ref", "aff"],
          },
        },
      },
    ],
    "/referrals": [{ body: { data: [], has_more: false } }],
  };
  const read = (replies: Record<string, Reply[]> = {}) =>
    affonso.read({ apiKey: "sk_live_test", fetch: api({ ...empty, ...replies }) });

  beforeEach(() => {
    calls.length = 0;
    // Waits pass at once, while the clock still moves by as much.
    vi.useFakeTimers().setTimerTickMode("nextTimerAsync");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads every page of affiliates and referrals with the key it was given", async () => {
    const result = await read({
      "/affiliates": [
        { body: { data: [affiliate()], pagination: { hasNextPage: true } } },
        {
          body: {
            data: [affiliate({ id: "aff_grace", email: "grace@example.com" })],
            pagination: { hasNextPage: false },
          },
        },
      ],
      "/referrals": [
        { body: { data: [referral(), referral({ id: "ref_2" })], has_more: true } },
        { body: { data: [referral({ id: "ref_3", affiliate_id: "aff_grace" })], has_more: false } },
      ],
    });
    expect(result.partners.rows).toHaveLength(2);
    expect(result.customers.rows.map(({ values }) => values.partnerEmail)).toEqual([
      "ada@example.com",
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(result.linkParams).toEqual(["ref", "via", "aff"]);
    expect(calls.filter(({ path }) => path === "/affiliates").map(({ query }) => query)).toEqual([
      expect.objectContaining({ page: "1", expand: "promoCodes,commissionOverrides" }),
      expect.objectContaining({ page: "2" }),
    ]);
    const cursors = calls.filter(({ path }) => path === "/referrals").map(({ query }) => query);
    expect(cursors[0]).not.toHaveProperty("starting_after");
    expect(cursors[1]).toMatchObject({ starting_after: "ref_2" });
    expect(new Set(calls.map(({ authorization }) => authorization))).toEqual(
      new Set(["Bearer sk_live_test"]),
    );
  });

  it("waits as long as Affonso asks, then goes on", async () => {
    const started = Date.now();
    await read({
      "/program/groups": [
        { status: 429, headers: { "retry-after": "30" } },
        { body: { data: [] } },
      ],
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(30_000);
  });

  it("tries again after an outage, and gives up when it lasts", async () => {
    await expect(
      read({ "/program/groups": [new Error("reset"), { status: 502 }, { body: { data: [] } }] }),
    ).resolves.toBeDefined();
    await expect(read({ "/program/groups": [new Error("reset")] })).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(read({ "/program/groups": [{ status: 429 }] })).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it.each([
    [refused(401, "INVALID_API_KEY"), "invalid_key"],
    [refused(403, "ACCOUNT_BANNED"), "invalid_key"],
    [refused(403, "INSUFFICIENT_PERMISSIONS"), "missing_permission"],
    [refused(400, "VALIDATION_ERROR"), "unavailable"],
    [{ body: { success: true } }, "unavailable"],
  ] as const)("says what is wrong, once and without the key: %#", async (reply, code) => {
    const error: unknown = await read({ "/affiliates": [reply] }).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "ImportSourceError", code });
    expect(String(error)).not.toContain("sk_live_test");
    expect(calls).toHaveLength(1);
  });

  it("never takes part of the customers for all of them", async () => {
    await expect(
      read({ "/referrals": [{ body: { data: [referral()], has_more: true } }] }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("stops at a program too large to read", async () => {
    let page = 0;
    const endless: typeof fetch = async (input, init) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input);
      if (!pathname.endsWith("/referrals")) return api(empty)(input, init);
      page++;
      const items = Array.from({ length: 5000 }, (_, i) => referral({ id: `ref_${page}_${i}` }));
      return Response.json({ data: items, has_more: true });
    };
    await expect(affonso.read({ apiKey: "sk_live_test", fetch: endless })).rejects.toMatchObject({
      code: "too_large",
    });
    expect(page).toBe(7);
  });
});
