import { describe, expect, it } from "vitest";
import type {
  RewardfulAffiliate,
  RewardfulCoupon,
  RewardfulData,
  RewardfulReferral,
} from "../src/client";
import { rewardful } from "../src/index";
import { toStandardRows } from "../src/rows";

// The answers follow the examples on developers.rewardful.com. Waiting, retries and refusals are
// core's (import-api.test.ts).

const affiliate = (overrides: Partial<RewardfulAffiliate> = {}): RewardfulAffiliate => ({
  id: "aff-ada",
  first_name: "Ada",
  last_name: "Example",
  email: "ada@example.com",
  state: "active",
  campaign: { id: "camp-main" },
  links: [{ url: "https://www.example.com/?via=ada", token: "ada" }],
  ...overrides,
});
const coupon = (overrides: Partial<RewardfulCoupon> = {}): RewardfulCoupon => ({
  id: "coupon-1",
  affiliate_id: "aff-ada",
  token: "ADA10",
  archived: false,
  ...overrides,
});
const referral = (overrides: Partial<RewardfulReferral> = {}): RewardfulReferral => ({
  id: "ref-1",
  customer: { id: "cus_1" },
  stripe_customer_id: "cus_1",
  affiliate: { email: "ada@example.com" },
  became_conversion_at: "2020-04-27T00:38:28.448Z",
  deactivated_at: null,
  ...overrides,
});
const link = (url: string | null) => ({ url, token: "ada" });
const campaigns = [
  { id: "camp-main", name: "Friends", default: true },
  { id: "camp-vip", name: "VIP", default: false },
];
const data = (overrides: Partial<RewardfulData> = {}): RewardfulData => ({
  affiliates: [affiliate()],
  campaigns,
  coupons: [],
  referrals: [],
  ...overrides,
});

describe("Rewardful data as standard rows", () => {
  it("turns an affiliate into a partner row with links, campaign and coupons", () => {
    const { partners } = toStandardRows(
      data({
        affiliates: [
          affiliate({
            campaign: { id: "camp-vip" },
            links: [
              { url: "https://www.example.com/?via=ada", token: "ada" },
              { url: "https://www.example.com/video?via=ada-video", token: "ada-video" },
            ],
          }),
        ],
        coupons: [
          coupon(),
          coupon({ id: "coupon-2", token: "ADA20" }),
          coupon({ id: "coupon-3", token: "OLD", archived: true }),
          coupon({ id: "coupon-4", token: "GRACE", affiliate_id: "aff-grace" }),
        ],
      }),
    );
    expect(partners.headers).toEqual(["name", "email", "codes", "group", "discount_codes"]);
    expect(partners.rows.map(({ cells }) => cells)).toEqual([
      ["Ada Example", "ada@example.com", "ada|ada-video", "VIP", "ADA10|ADA20"],
    ]);
  });

  it("puts nobody in a group for being in the default campaign", () => {
    const { partners } = toStandardRows(data());
    expect(partners.rows[0]?.values).toEqual({
      name: "Ada Example",
      email: "ada@example.com",
      codes: "ada",
    });
  });

  it("brings over active affiliates only, and counts the others", () => {
    const { partners, leftOut } = toStandardRows(
      data({
        affiliates: [
          affiliate(),
          affiliate({ id: "aff-2", state: "disabled" }),
          affiliate({ id: "aff-3", state: "suspicious" }),
        ],
      }),
    );
    expect(partners.rows).toHaveLength(1);
    expect(leftOut.partners).toBe(2);
  });

  it("finds the parameter in the links themselves", () => {
    const { linkParams } = toStandardRows(
      data({
        affiliates: [
          affiliate({
            links: [
              link("https://www.example.com/?utm_source=x&via=Ada"),
              link("https://www.example.com/?ref=ada"),
              // After a #, where no parameter of ours can find it.
              link("https://www.example.com/#aff=ada"),
              link("not a link"),
              link(null),
            ],
          }),
          affiliate({ id: "aff-2", links: null }),
        ],
      }),
    );
    expect(linkParams).toEqual(["via", "ref"]);
  });

  it("dates only customers who paid, and leaves out who earns nobody anything", () => {
    const { customers, leftOut } = toStandardRows(
      data({
        referrals: [
          referral(),
          referral({ customer: { id: "ctm_2" }, stripe_customer_id: null }),
          referral({ stripe_customer_id: "cus_3", became_conversion_at: null }),
          referral({ stripe_customer_id: null, customer: null, became_conversion_at: null }),
          referral({ stripe_customer_id: "cus_5", deactivated_at: "2024-01-01T00:00:00Z" }),
          // Paid, but unknown to the payment provider: a row, so the import reports it.
          referral({ stripe_customer_id: null, customer: null }),
        ],
      }),
    );
    expect(customers.headers).toEqual(["customer_id", "partner_email", "first_payment_date"]);
    expect(customers.rows.map(({ cells }) => cells)).toEqual([
      ["cus_1", "ada@example.com", "2020-04-27T00:38:28.448Z"],
      ["ctm_2", "ada@example.com", "2020-04-27T00:38:28.448Z"],
      ["cus_3", "ada@example.com", ""],
      ["", "ada@example.com", "2020-04-27T00:38:28.448Z"],
    ]);
    expect(leftOut.customers).toBe(2);
  });
});

describe("reading Rewardful's API", () => {
  const calls: { path: string; query: URLSearchParams; authorization: string | null }[] = [];
  /** The pages of each list, by path. */
  const read = (lists: Record<string, object[][]>, pagination: object = {}) => {
    calls.length = 0;
    const fake: typeof fetch = async (input, init) => {
      const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
      const path = pathname.replace("/v1", "");
      calls.push({
        path,
        query: searchParams,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const pages = lists[path] ?? [[]];
      const page = Number(searchParams.get("page"));
      return Response.json({
        pagination: { next_page: page < pages.length ? page + 1 : null, ...pagination },
        data: pages[page - 1],
      });
    };
    return rewardful.read({ apiKey: "ABC123", fetch: fake });
  };

  it("reads every page of every list, with the secret as the user name", async () => {
    const result = await read({
      "/affiliates": [[affiliate({ id: "aff-2" })], [affiliate()]],
      "/campaigns": [campaigns],
      "/affiliate_coupons": [[coupon()], [coupon({ id: "coupon-2", token: "ADA20" })]],
      "/referrals": [[referral({ id: "newer" })], [referral({ stripe_customer_id: "cus_old" })]],
    });
    expect(result.partners.rows).toHaveLength(2);
    expect(result.partners.rows[1]?.values.discountCodes).toBe("ADA10|ADA20");
    // Newest first there, oldest first here.
    expect(result.customers.rows.map(({ values }) => values.customerId)).toEqual([
      "cus_old",
      "cus_1",
    ]);
    expect(new Set(calls.map(({ authorization }) => authorization))).toEqual(
      new Set([`Basic ${Buffer.from("ABC123:").toString("base64")}`]),
    );
    const first = (path: string) => calls.find((call) => call.path === path)?.query;
    expect(first("/affiliates")?.getAll("expand[]")).toEqual(["campaign", "links"]);
    expect(first("/referrals")?.getAll("conversion_state[]")).toEqual(["lead", "conversion"]);
    expect(first("/referrals")?.getAll("expand[]")).toEqual(["affiliate"]);
  });

  it("does not take a list that does not say where it ends for a whole one", async () => {
    await expect(read({}, { next_page: undefined })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("stops at once at a program too large to read", async () => {
    await expect(read({}, { total_count: 50_000 })).rejects.toMatchObject({ code: "too_large" });
    expect(calls).toHaveLength(1);
  });
});
