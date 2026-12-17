import { array, assert, constantFrom, integer, property, record, type Arbitrary } from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CouponTemplate,
  decodeCouponTemplate,
  encodeCouponTemplate,
} from "~/server/billing/web/coupons";

const nameArbitrary = array(constantFrom(..."abcXYZ 0123-é中✓".split("")), {
  minLength: 1,
  maxLength: 30,
}).map((chars) => chars.join(""));

const productIdArbitrary = constantFrom("prod_a", "prod_b", "price_1", "pdl_pro_1");

const templateArbitrary: Arbitrary<CouponTemplate> = record({
  name: nameArbitrary,
  percentOff: integer({ min: 1, max: 10_000 }).map((value) => value / 100),
  duration: constantFrom("once", "forever", "repeating" as const),
  durationInMonths: integer({ min: 1, max: 120 }),
  appliesToProducts: array(productIdArbitrary, { maxLength: 5 }),
}).map((template) => ({
  ...template,
  durationInMonths: template.duration === "repeating" ? template.durationInMonths : null,
}));

describe("web coupon templates", () => {
  it("round-trips every valid template as an opaque, versioned, URL-safe string", () => {
    assert(
      property(templateArbitrary, (template) => {
        const encoded = encodeCouponTemplate(template);
        expect(encoded).toMatch(/^brc1_[A-Za-z0-9_-]+$/);
        expect(decodeCouponTemplate(encoded)).toEqual(template);
      }),
      { numRuns: 150 },
    );
  });

  it("round-trips a non-ASCII name", () => {
    const template: CouponTemplate = {
      name: "Café 合作伙伴 ✓",
      percentOff: 12.5,
      duration: "repeating",
      durationInMonths: 3,
      appliesToProducts: ["prod_a"],
    };
    expect(decodeCouponTemplate(encodeCouponTemplate(template))).toEqual(template);
  });

  it("rejects anything that is not a valid encoded template", () => {
    for (const value of [
      "",
      "not-a-template",
      "brc1_",
      "brc2_e30",
      "brc1_!!!",
      `brc1_${btoa("not json").replace(/=+$/, "")}`,
      `brc1_${btoa("null").replace(/=+$/, "")}`,
      `brc1_${btoa(JSON.stringify({ name: "x" })).replace(/=+$/, "")}`,
      `brc1_${btoa(
        JSON.stringify({
          name: "x",
          percentOff: 10,
          duration: "once",
          durationInMonths: null,
          appliesToProducts: [],
          extra: true,
        }),
      )
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")}`,
      `brc1_${btoa(
        JSON.stringify({
          name: "",
          percentOff: 10,
          duration: "once",
          durationInMonths: null,
          appliesToProducts: [],
        }),
      )
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")}`,
      encodeCouponTemplate({
        name: "ok",
        percentOff: 10,
        duration: "once",
        durationInMonths: null,
        appliesToProducts: [],
      }) + "A",
    ]) {
      expect(() => decodeCouponTemplate(value)).toThrow("Not a betterrewards coupon template");
    }
  });

  it("validates templates before encoding", () => {
    expect(() =>
      encodeCouponTemplate({
        name: "",
        percentOff: 10,
        duration: "once",
        durationInMonths: null,
        appliesToProducts: [],
      }),
    ).toThrow("Coupon template name must be 1 to 200 characters");
    expect(() =>
      encodeCouponTemplate({
        name: "Bad percent",
        percentOff: 0,
        duration: "once",
        durationInMonths: null,
        appliesToProducts: [],
      }),
    ).toThrow("Coupon template percentOff must be greater than 0 and at most 100");
    expect(() =>
      encodeCouponTemplate({
        name: "Repeating without months",
        percentOff: 10,
        duration: "repeating",
        durationInMonths: null,
        appliesToProducts: [],
      }),
    ).toThrow("A repeating coupon template needs 1 to 120 durationInMonths");
    expect(() =>
      encodeCouponTemplate({
        name: "Once with months",
        percentOff: 10,
        duration: "once",
        durationInMonths: 3,
        appliesToProducts: [],
      }),
    ).toThrow("Only a repeating coupon template has durationInMonths");
  });
});
