import type Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { createStripeAccount } from "~/server/billing/providers/stripe/account";

describe("Stripe promotion codes by their text", () => {
  it("finds the active code anybody can use, and leaves out what Stripe does not have", async () => {
    const asked: object[] = [];
    const codes = [
      { id: "promo_vip", code: "ADA10", customer: "cus_vip", promotion: { coupon: "cpn_vip" } },
      { id: "promo_ada", code: "ADA10", customer: null, promotion: { coupon: { id: "cpn_1" } } },
      { id: "promo_own", code: "OWN", customer: "cus_vip", promotion: { coupon: "cpn_vip" } },
    ];
    const stripe = {
      promotionCodes: {
        list: async (query: { code: string; active: boolean }) => {
          asked.push(query);
          return { data: codes.filter(({ code }) => code === query.code.toUpperCase()) };
        },
      },
    } as unknown as Stripe;
    const account = createStripeAccount(stripe, "https://app.example.com/webhooks/stripe");

    const found = await account.findPromotionCodes(["ada10", "OWN", "GONE"]);
    expect([...found]).toEqual([["ada10", { id: "promo_ada", code: "ADA10", couponId: "cpn_1" }]]);
    expect(asked[0]).toMatchObject({ code: "ada10", active: true });
  });
});
