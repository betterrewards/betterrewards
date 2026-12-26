import { describe, expect, it } from "vitest";
import { decodeCouponTemplate, encodeCouponTemplate } from "~/server/billing/web/coupons";
import { createPolarClient } from "~/server/billing/providers/polar/client";
import { createPolarPromotionCodes } from "~/server/billing/providers/polar/promotion-codes";
import { createFakePolarApi } from "../fixtures/polar-api";
import { POLAR_NOW, polarDiscountPayload } from "../fixtures/polar";

function setup(options: Parameters<typeof createFakePolarApi>[0] = {}) {
  const api = createFakePolarApi(options);
  const client = createPolarClient({
    apiKey: "polar_oat_test_token",
    mode: "sandbox",
    fetch: api.fetch,
    now: () => POLAR_NOW,
  });
  return { api, client, issuer: createPolarPromotionCodes(client) };
}

const TEMPLATE = {
  name: "Acme Program",
  percentOff: 25.5,
  duration: "repeating" as const,
  durationInMonths: 3,
  appliesToProducts: ["prod_a", "prod_b"],
};

describe("Polar promotion codes", () => {
  it("encodes a program coupon as an opaque template without calling Polar", async () => {
    const { api, issuer } = setup();
    const couponId = await issuer.createCoupon(TEMPLATE);
    expect(couponId).toMatch(/^brc1_/);
    expect(decodeCouponTemplate(couponId)).toEqual(TEMPLATE);
    expect(api.calls).toHaveLength(0);
  });

  it("creates a discount for the partner's code from the template and maps its id", async () => {
    const { api, issuer } = setup();
    const couponId = await issuer.createCoupon(TEMPLATE);
    const created = await issuer.createPromotionCode({
      couponId,
      code: "PAT-25",
      metadata: { betterrewards_partner_id: "ptr_1" },
    });
    expect(created).toEqual({ id: "disc_polar_1", code: "PAT25" });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/discounts/",
    });
    expect(api.calls[0]?.body).toEqual({
      name: "Acme Program",
      type: "percentage",
      basis_points: 2550,
      duration: "repeating",
      duration_in_months: 3,
      code: "PAT25",
      products: ["prod_a", "prod_b"],
      metadata: { betterrewards_partner_id: "ptr_1" },
    });
  });

  it("handles once/forever coupons without a product restriction and rejects bad codes/templates", async () => {
    const { api, issuer } = setup();
    const couponId = await issuer.createCoupon({
      ...TEMPLATE,
      duration: "forever",
      durationInMonths: null,
      appliesToProducts: [],
      percentOff: 10,
    });
    await expect(
      issuer.createPromotionCode({ couponId, code: "SAVE10", metadata: {} }),
    ).resolves.toEqual({ id: "disc_polar_1", code: "SAVE10" });
    expect(api.calls[0]?.body).toEqual({
      name: "Acme Program",
      type: "percentage",
      basis_points: 1000,
      duration: "forever",
      code: "SAVE10",
      metadata: {},
    });
    await expect(
      issuer.createPromotionCode({ couponId, code: "ab", metadata: {} }),
    ).rejects.toThrow("at least 3");
    await expect(
      issuer.createPromotionCode({ couponId: "not-a-template", code: "ABC", metadata: {} }),
    ).rejects.toThrow("coupon template");

    const onceCoupon = await issuer.createCoupon({
      ...TEMPLATE,
      duration: "once",
      durationInMonths: null,
    });
    await issuer.createPromotionCode({ couponId: onceCoupon, code: "ONCEONLY", metadata: {} });
    expect(api.calls[1]?.body).toMatchObject({ duration: "once" });
    expect(api.calls[1]?.body).not.toHaveProperty("duration_in_months");
  });

  it("surfaces an auth refusal when Polar will not create the discount", async () => {
    const { issuer, api } = setup({ failDiscountCreate: "auth" });
    const couponId = await issuer.createCoupon(TEMPLATE);
    await expect(
      issuer.createPromotionCode({ couponId, code: "SAVE20", metadata: {} }),
    ).rejects.toThrow("Polar did not allow creating a discount");
    await expect(
      issuer.createPromotionCode({ couponId: "bad", code: "SAVE20", metadata: {} }),
    ).rejects.toThrow("coupon template");
    expect(api.discounts).toHaveLength(0);
  });

  it("toggles a code through ends_at and reports availability and deletion", async () => {
    const { issuer, client, api } = setup();
    const couponId = await issuer.createCoupon(TEMPLATE);
    const created = await issuer.createPromotionCode({
      couponId,
      code: "TOGGLE",
      metadata: {},
    });
    await expect(issuer.promotionCodeActive(created.id)).resolves.toBe(true);
    await expect(client.findActiveDiscountByCode("toggle")).resolves.toMatchObject({
      id: created.id,
    });

    await issuer.setPromotionCodeActive(created.id, false);
    expect(api.discounts[0]?.ends_at).toBe(POLAR_NOW.toISOString());
    await expect(issuer.promotionCodeActive(created.id)).resolves.toBe(false);
    await expect(issuer.isPromotionCodeTaken("toggle")).resolves.toBe(false);

    await issuer.setPromotionCodeActive(created.id, true);
    expect(api.discounts[0]?.ends_at).toBeNull();
    await expect(issuer.promotionCodeActive(created.id)).resolves.toBe(true);
    await expect(issuer.isPromotionCodeTaken("toggle")).resolves.toBe(true);
    await expect(issuer.isPromotionCodeTaken("TOGGLE")).resolves.toBe(true);
    await expect(issuer.isPromotionCodeTaken("bad code!")).resolves.toBe(false);
    await expect(issuer.isPromotionCodeTaken("ab")).resolves.toBe(false);

    await client.deleteDiscount(created.id);
    await expect(issuer.promotionCodeActive(created.id)).resolves.toBeNull();
    await expect(issuer.retrievePromotionCode(created.id)).resolves.toBeNull();
  });

  it("retrieves and maps an existing percentage discount back into a coupon template", async () => {
    const { issuer, api } = setup();
    api.pushDiscount(
      polarDiscountPayload({
        id: "disc_existing",
        name: "Existing",
        code: "EXT15",
        type: "percentage",
        basis_points: 1500,
        duration: "repeating",
        duration_in_months: 2,
        products: [{ id: "prod_x" }],
      }),
    );
    const found = await issuer.findPromotionCodes(["ext15", "MISSING"]);
    expect(found).toEqual(
      new Map([["ext15", await issuer.retrievePromotionCode("disc_existing")]]),
    );
    const promo = await issuer.retrievePromotionCode("disc_existing");
    expect(promo).toMatchObject({ id: "disc_existing", code: "EXT15" });
    expect(decodeCouponTemplate(promo?.couponId ?? "")).toEqual({
      name: "Existing",
      percentOff: 15,
      duration: "repeating",
      durationInMonths: 2,
      appliesToProducts: ["prod_x"],
    });
  });

  it("keeps a non-percentage discount's id as its coupon id and ignores code-less discounts", async () => {
    const { issuer, api } = setup();
    api.pushDiscount(
      polarDiscountPayload({
        id: "disc_fixed",
        code: "FIXED",
        type: "fixed",
        basis_points: undefined,
      }),
    );
    api.pushDiscount(polarDiscountPayload({ id: "disc_no_code", code: null }));
    await expect(issuer.retrievePromotionCode("disc_fixed")).resolves.toEqual({
      id: "disc_fixed",
      code: "FIXED",
      couponId: "disc_fixed",
    });
    await expect(issuer.retrievePromotionCode("disc_no_code")).resolves.toBeNull();
    // A template that cannot be encoded (more than 120 months) falls back to the discount id.
    api.pushDiscount(
      polarDiscountPayload({
        id: "disc_long",
        code: "LONG",
        duration: "repeating",
        duration_in_months: 200,
      }),
    );
    await expect(issuer.retrievePromotionCode("disc_long")).resolves.toEqual({
      id: "disc_long",
      code: "LONG",
      couponId: "disc_long",
    });
  });

  it("round-trips a template even when a code contains punctuation", async () => {
    const { issuer } = setup();
    const couponId = encodeCouponTemplate(TEMPLATE);
    const created = await issuer.createPromotionCode({
      couponId,
      code: "a_b-c.d",
      metadata: {},
    });
    expect(created.code).toBe("abcd");
    expect(decodeCouponTemplate(couponId)).toEqual(TEMPLATE);
  });
});
