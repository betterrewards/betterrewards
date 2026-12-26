import { describe, expect, it } from "vitest";
import type { CreemClient, CreemDiscountRecord } from "~/server/billing/providers/creem/client";
import { createCreemPromotionCodes } from "~/server/billing/providers/creem/promotion-codes";
import { ensureCreemWebhookEndpoint } from "~/server/billing/providers/creem/setup";
import { decodeCouponTemplate, encodeCouponTemplate } from "~/server/billing/web/coupons";
import { CREEM_REQUIRED_EVENTS } from "@betterrewards/creem";

const unused = async (): Promise<never> => {
  throw new Error("not used");
};

function fakeClient(overrides: Partial<CreemClient> = {}): CreemClient {
  return {
    mode: "sandbox",
    baseUrl: "https://test-api.creem.io/v1",
    verifyCredentials: unused,
    listProducts: unused,
    listProductPrices: unused,
    listCatalog: async () => [
      { id: "prod_a", name: "A", active: true, prices: [] },
      { id: "prod_b", name: "B", active: false, prices: [] },
    ],
    createDiscount: unused,
    getDiscount: unused,
    getDiscountByCode: unused,
    findActiveDiscountByCode: unused,
    updateDiscount: unused,
    disableDiscount: unused,
    deleteDiscount: unused,
    listWebhooks: unused,
    getWebhook: unused,
    createWebhook: unused,
    updateWebhook: unused,
    getWebhookSecret: unused,
    deleteWebhook: unused,
    getCustomerEmail: unused,
    ...overrides,
  };
}

const activeDiscount = (overrides: Partial<CreemDiscountRecord> = {}): CreemDiscountRecord => ({
  id: "dis_1",
  status: "active",
  name: "Partner code",
  code: "PARTNER10",
  type: "percentage",
  percentage: 10,
  duration: "repeating",
  duration_in_months: 3,
  applies_to_products: ["prod_a"],
  ...overrides,
});

describe("Creem promotion codes", () => {
  it("stores program coupons as templates and creates a Creem percentage discount with the partner code", async () => {
    const created: unknown[] = [];
    const issuer = createCreemPromotionCodes(
      fakeClient({
        createDiscount: async (input) => {
          created.push(input);
          return activeDiscount({ id: "dis_new", code: input.code });
        },
      }),
    );
    const couponId = await issuer.createCoupon({
      name: "Program name",
      percentOff: 12.5,
      duration: "repeating",
      durationInMonths: 2,
      appliesToProducts: ["prod_a"],
    });
    expect(couponId).toMatch(/^brc1_/);
    expect(decodeCouponTemplate(couponId)).toMatchObject({
      name: "Program name",
      percentOff: 12.5,
      duration: "repeating",
      durationInMonths: 2,
      appliesToProducts: ["prod_a"],
    });

    const code = await issuer.createPromotionCode({
      couponId,
      code: "PARTNER12",
      metadata: { betterrewards_partner_id: "ptr_1" },
    });
    expect(code).toEqual({ id: "dis_new", code: "PARTNER12" });
    expect(created).toEqual([
      {
        name: "Program name",
        code: "PARTNER12",
        percentOff: 12.5,
        duration: "repeating",
        durationInMonths: 2,
        appliesToProducts: ["prod_a"],
      },
    ]);
  });

  it("uses the active catalog when the coupon template has no product restriction", async () => {
    const created: { appliesToProducts?: readonly string[] }[] = [];
    const issuer = createCreemPromotionCodes(
      fakeClient({
        createDiscount: async (input) => {
          created.push(input);
          return activeDiscount({ id: "dis_catalog", code: input.code });
        },
      }),
    );
    const couponId = encodeCouponTemplate({
      name: "All products",
      percentOff: 5,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: [],
    });
    await issuer.createPromotionCode({ couponId, code: "ALL5", metadata: {} });
    expect(created[0]?.appliesToProducts).toEqual(["prod_a"]);
  });

  it("fails creating a code when the catalog has no active product", async () => {
    const issuer = createCreemPromotionCodes(fakeClient({ listCatalog: async () => [] }));
    const couponId = encodeCouponTemplate({
      name: "All products",
      percentOff: 5,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: [],
    });
    await expect(
      issuer.createPromotionCode({ couponId, code: "ALL5", metadata: {} }),
    ).rejects.toMatchObject({ code: "no_products" });
  });

  it("checks taken codes and maps existing percentage discounts back to a template", async () => {
    const issuer = createCreemPromotionCodes(
      fakeClient({
        findActiveDiscountByCode: async (code) =>
          code.toUpperCase() === "PARTNER10" ? activeDiscount() : null,
        getDiscount: async (id) =>
          id === "dis_1"
            ? activeDiscount()
            : id === "dis_fixed"
              ? activeDiscount({ type: "fixed", percentage: undefined, amount: 500 })
              : id === "dis_zero"
                ? activeDiscount({ percentage: 0, amount: 0 })
                : id === "dis_short"
                  ? activeDiscount({
                      duration: "repeating",
                      duration_in_months: null,
                      name: undefined,
                    })
                  : null,
      }),
    );
    expect(await issuer.isPromotionCodeTaken("PARTNER10")).toBe(true);
    expect(await issuer.isPromotionCodeTaken("OTHER")).toBe(false);
    const found = await issuer.findPromotionCodes(["partner10", "PARTNER10", "OTHER"]);
    expect([...found.keys()]).toEqual(["partner10"]);
    expect(found.get("partner10")).toMatchObject({ id: "dis_1", code: "PARTNER10" });

    const mapped = await issuer.retrievePromotionCode("dis_1");
    expect(mapped).toMatchObject({ id: "dis_1", code: "PARTNER10" });
    expect(decodeCouponTemplate(mapped?.couponId ?? "")).toMatchObject({
      percentOff: 10,
      duration: "repeating",
      durationInMonths: 3,
      appliesToProducts: ["prod_a"],
    });
    const short = await issuer.retrievePromotionCode("dis_short");
    expect(decodeCouponTemplate(short?.couponId ?? "")).toMatchObject({
      name: "PARTNER10",
      durationInMonths: 1,
    });
    expect(await issuer.retrievePromotionCode("missing")).toBeNull();
    await expect(issuer.retrievePromotionCode("dis_fixed")).rejects.toMatchObject({
      code: "unsupported_discount",
    });
    await expect(issuer.retrievePromotionCode("dis_zero")).rejects.toMatchObject({
      code: "unsupported_discount",
    });
  });

  it("turns a code off by deleting it and back on by making the same code again", async () => {
    const disabled: string[] = [];
    const created: unknown[] = [];
    const issuer = createCreemPromotionCodes(
      fakeClient({
        getDiscount: async (id) =>
          id === "dis_active"
            ? activeDiscount()
            : id === "dis_deleted"
              ? activeDiscount({ status: "deleted" })
              : null,
        disableDiscount: async (id) => {
          disabled.push(id);
        },
        createDiscount: async (input) => {
          created.push(input);
          return activeDiscount({ id: "dis_again", code: input.code });
        },
      }),
    );
    const coupon = await issuer.createCoupon({
      name: "Program",
      percentOff: 10,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: ["prod_1"],
    });
    const context = { code: "PARTNER10", couponId: coupon, metadata: {} };

    // Already on: nothing to do.
    await expect(
      issuer.setPromotionCodeActive("dis_active", true, context),
    ).resolves.toBeUndefined();
    await issuer.setPromotionCodeActive("dis_active", false);
    expect(disabled).toEqual(["dis_active"]);
    // Off (deleted, or gone): the same code again, under a new id.
    await expect(issuer.setPromotionCodeActive("dis_deleted", true, context)).resolves.toEqual({
      id: "dis_again",
      code: "PARTNER10",
    });
    await expect(issuer.setPromotionCodeActive("missing", true, context)).resolves.toMatchObject({
      id: "dis_again",
    });
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({ code: "PARTNER10", percentOff: 10 });
    // Without the code and coupon it cannot be made again.
    await expect(issuer.setPromotionCodeActive("dis_deleted", true)).rejects.toThrow(
      "needs its code and coupon",
    );
    expect(await issuer.promotionCodeActive("dis_active")).toBe(true);
    expect(await issuer.promotionCodeActive("dis_deleted")).toBe(false);
    expect(await issuer.promotionCodeActive("missing")).toBeNull();
  });
});

describe("Creem webhook endpoint management", () => {
  const webhookUrl = "https://rewards.example.com/api/webhooks/billing/creem";

  it("reuses an existing endpoint and updates it when its URL, events or status differ", async () => {
    const updates: unknown[] = [];
    const client = fakeClient({
      listWebhooks: async () => [
        {
          id: "wh_old",
          url: "https://old.example.com/api/webhooks/billing/creem",
          status: "disabled",
          events: ["checkout.completed"],
        },
      ],
      updateWebhook: async (id, input) => {
        updates.push({ id, input });
        return {
          id,
          ...(input.url !== undefined ? { url: input.url } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.events !== undefined ? { events: [...input.events] } : {}),
        };
      },
      getWebhookSecret: async () => "whsec_existing",
      createWebhook: async () => {
        throw new Error("should not create");
      },
    });
    const ensured = await ensureCreemWebhookEndpoint(client, {
      existingId: "wh_old",
      webhookUrl,
      storedSecret: null,
    });
    expect(ensured).toEqual({ status: "exists", id: "wh_old", secret: "whsec_existing" });
    expect(updates).toEqual([
      {
        id: "wh_old",
        input: {
          url: webhookUrl,
          events: [...CREEM_REQUIRED_EVENTS],
          status: "enabled",
        },
      },
    ]);
  });

  it("leaves a matching enabled endpoint alone and prefers its readable secret", async () => {
    const client = fakeClient({
      listWebhooks: async () => [
        {
          id: "wh_ok",
          url: webhookUrl,
          status: "enabled",
          events: [...CREEM_REQUIRED_EVENTS],
        },
      ],
      updateWebhook: async () => {
        throw new Error("should not update");
      },
      getWebhookSecret: async () => null,
    });
    expect(
      await ensureCreemWebhookEndpoint(client, {
        existingId: "wh_ok",
        webhookUrl,
        storedSecret: "whsec_stored",
      }),
    ).toEqual({ status: "exists", id: "wh_ok", secret: "whsec_stored" });
  });

  it("creates an endpoint and falls back to fetching its secret when create omits it", async () => {
    const client = fakeClient({
      listWebhooks: async () => [],
      createWebhook: async (input) => ({ id: "wh_new", url: input.url, events: [...input.events] }),
      getWebhookSecret: async () => "whsec_fetched",
    });
    expect(
      await ensureCreemWebhookEndpoint(client, {
        existingId: null,
        webhookUrl,
        storedSecret: null,
      }),
    ).toEqual({ status: "created", id: "wh_new", secret: "whsec_fetched" });
  });

  it("throws when neither the endpoint nor its secret can be read", async () => {
    const noSecret = fakeClient({
      listWebhooks: async () => [{ id: "wh_ok", url: webhookUrl, status: "enabled", events: [] }],
      getWebhookSecret: async () => null,
    });
    await expect(
      ensureCreemWebhookEndpoint(noSecret, {
        existingId: "wh_ok",
        webhookUrl,
        storedSecret: null,
      }),
    ).rejects.toThrow("no readable signing secret");
    const createNoSecret = fakeClient({
      listWebhooks: async () => [],
      createWebhook: async (input) => ({ id: "wh_new", url: input.url }),
      getWebhookSecret: async () => null,
    });
    await expect(
      ensureCreemWebhookEndpoint(createNoSecret, {
        existingId: null,
        webhookUrl,
        storedSecret: null,
      }),
    ).rejects.toThrow("did not return a signing secret");
  });
});
