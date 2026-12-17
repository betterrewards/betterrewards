/**
 * Coupon templates for providers whose discount objects are created per code (no separate
 * coupon/code split). `PromotionCodeIssuer.createCoupon` stores an encoded template as the
 * program's `couponId`; each provider's `createPromotionCode` decodes it and creates its own
 * discount with that code. Opaque, versioned and URL-safe (`brc1_<base64url json>`).
 */

export type CouponDuration = "once" | "forever" | "repeating";

export type CouponTemplateInput = {
  name: string;
  percentOff: number;
  duration: CouponDuration;
  durationInMonths: number | null;
  /** Limits the discount to these catalog products. Empty = every product. */
  appliesToProducts: readonly string[];
};

export type CouponTemplate = Omit<CouponTemplateInput, "appliesToProducts"> & {
  appliesToProducts: string[];
};

const TEMPLATE_PREFIX = "brc1_";
const DURATIONS: readonly string[] = ["once", "forever", "repeating"];

function isCouponDuration(value: unknown): value is CouponDuration {
  return typeof value === "string" && DURATIONS.includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validate(input: CouponTemplateInput): CouponTemplate {
  if (typeof input.name !== "string" || input.name.length === 0 || input.name.length > 200) {
    throw new Error("Coupon template name must be 1 to 200 characters");
  }
  if (
    typeof input.percentOff !== "number" ||
    !Number.isFinite(input.percentOff) ||
    input.percentOff <= 0 ||
    input.percentOff > 100
  ) {
    throw new Error("Coupon template percentOff must be greater than 0 and at most 100");
  }
  if (!DURATIONS.includes(input.duration)) {
    throw new Error("Coupon template duration must be once, forever or repeating");
  }
  if (input.duration === "repeating") {
    if (
      typeof input.durationInMonths !== "number" ||
      !Number.isInteger(input.durationInMonths) ||
      input.durationInMonths < 1 ||
      input.durationInMonths > 120
    ) {
      throw new Error("A repeating coupon template needs 1 to 120 durationInMonths");
    }
  } else if (input.durationInMonths !== null) {
    throw new Error("Only a repeating coupon template has durationInMonths");
  }
  if (!Array.isArray(input.appliesToProducts)) {
    throw new Error("Coupon template appliesToProducts must be an array");
  }
  for (const productId of input.appliesToProducts) {
    if (typeof productId !== "string" || productId.length === 0 || productId.length > 200) {
      throw new Error("Coupon template product ids must be non-empty strings");
    }
  }
  return {
    name: input.name,
    percentOff: input.percentOff,
    duration: input.duration,
    durationInMonths: input.durationInMonths,
    appliesToProducts: [...input.appliesToProducts],
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid coupon template encoding");
  const padded =
    value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** Encodes a coupon template as an opaque, versioned, URL-safe string. */
export function encodeCouponTemplate(input: CouponTemplateInput): string {
  const template = validate(input);
  const json = JSON.stringify(template);
  return `${TEMPLATE_PREFIX}${bytesToBase64Url(new TextEncoder().encode(json))}`;
}

/** Reverses `encodeCouponTemplate`; rejects anything that is not a valid template. */
export function decodeCouponTemplate(value: string): CouponTemplate {
  if (typeof value !== "string" || !value.startsWith(TEMPLATE_PREFIX)) {
    throw new Error("Not a betterrewards coupon template");
  }
  const encoded = value.slice(TEMPLATE_PREFIX.length);
  if (encoded.length === 0) throw new Error("Not a betterrewards coupon template");
  let parsed: unknown;
  try {
    const bytes = base64UrlToBytes(encoded);
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Not a betterrewards coupon template");
  }
  if (!isRecord(parsed)) throw new Error("Not a betterrewards coupon template");
  const keys = Object.keys(parsed).toSorted();
  if (
    keys.join(",") !==
    ["appliesToProducts", "duration", "durationInMonths", "name", "percentOff"].join(",")
  ) {
    throw new Error("Not a betterrewards coupon template");
  }
  if (
    typeof parsed.name !== "string" ||
    typeof parsed.percentOff !== "number" ||
    !isCouponDuration(parsed.duration) ||
    (typeof parsed.durationInMonths !== "number" && parsed.durationInMonths !== null) ||
    !Array.isArray(parsed.appliesToProducts)
  ) {
    throw new Error("Not a betterrewards coupon template");
  }
  const appliesToProducts: string[] = [];
  for (const productId of parsed.appliesToProducts) {
    if (typeof productId !== "string") {
      throw new Error("Not a betterrewards coupon template");
    }
    appliesToProducts.push(productId);
  }
  try {
    return validate({
      name: parsed.name,
      percentOff: parsed.percentOff,
      duration: parsed.duration,
      durationInMonths: parsed.durationInMonths,
      appliesToProducts,
    });
  } catch {
    throw new Error("Not a betterrewards coupon template");
  }
}
