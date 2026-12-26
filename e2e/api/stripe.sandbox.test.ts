import { describe, expect, it } from "vitest";
import { createStripeAccount } from "../../apps/app/src/server/billing/providers/stripe/account";
import { createStripeClient } from "../../apps/app/src/server/billing/providers/stripe/gateway";
import { checkCodeLookup } from "./code-lookup";

// Stripe test mode: promotion codes looked up by their text. Skipped unless STRIPE_API_KEY is a
// test key; the coupon it makes is deleted, its (inactive) promotion code stays, as Stripe keeps
// them.

const apiKey = process.env.STRIPE_API_KEY?.trim() ?? "";

describe.skipIf(!/^[rs]k_test_/.test(apiKey))("stripe test API", () => {
  it("finds a promotion code by its text", async () => {
    expect.hasAssertions();
    const stripe = createStripeClient(apiKey);
    await checkCodeLookup(createStripeAccount(stripe, ""), async ({ id, couponId }) => {
      await stripe.promotionCodes.update(id, { active: false });
      await stripe.coupons.del(couponId);
    });
  });
});
