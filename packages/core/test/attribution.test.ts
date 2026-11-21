import { describe, expect, it } from "vitest";
import {
  type AttributionPartner,
  canEarnFromExistingReferral,
  createClickId,
  decideAttribution,
  parseClickId,
} from "../src/index";

const occurredAt = new Date("2026-06-15T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const partners = new Map<string, AttributionPartner>([
  ["ptr_click", { status: "approved", attributionWindowDays: 30 }],
  ["ptr_code", { status: "approved", attributionWindowDays: 30 }],
  ["ptr_suspended", { status: "suspended", attributionWindowDays: 30 }],
  ["ptr_pending", { status: "pending", attributionWindowDays: 30 }],
]);

const click = (partnerId: string, ageDays: number) => ({
  clickId: "clk_0123456789abcdef0123456789abcdef",
  partnerId,
  createdAt: new Date(occurredAt.getTime() - ageDays * DAY),
});

describe("decideAttribution", () => {
  it("keeps an existing referral (renewals need no cookie)", () => {
    expect(
      decideAttribution({
        existingReferral: { referralId: "ref_1", partnerId: "ptr_suspended" },
        promotionCodePartnerId: "ptr_code",
        click: click("ptr_click", 1),
        partners,
        occurredAt,
      }),
    ).toEqual({ kind: "existing", referralId: "ref_1", partnerId: "ptr_suspended" });
  });

  it("prefers a promotion code over a click (single touch, code wins)", () => {
    expect(
      decideAttribution({
        existingReferral: null,
        promotionCodePartnerId: "ptr_code",
        click: click("ptr_click", 1),
        partners,
        occurredAt,
      }),
    ).toEqual({ kind: "new", partnerId: "ptr_code", source: "promotion_code", clickId: null });
  });

  it("attributes a click inside the partner's window", () => {
    expect(
      decideAttribution({
        existingReferral: null,
        promotionCodePartnerId: null,
        click: click("ptr_click", 30),
        partners,
        occurredAt,
      }),
    ).toEqual({
      kind: "new",
      partnerId: "ptr_click",
      source: "click",
      clickId: "clk_0123456789abcdef0123456789abcdef",
    });
  });

  it("rejects a click older than the window", () => {
    expect(
      decideAttribution({
        existingReferral: null,
        promotionCodePartnerId: null,
        click: {
          ...click("ptr_click", 30),
          createdAt: new Date(occurredAt.getTime() - 30 * DAY - 1),
        },
        partners,
        occurredAt,
      }),
    ).toEqual({ kind: "none", reason: "click_outside_window" });
  });

  it("falls back to the click when the promotion code's partner cannot take new referrals", () => {
    expect(
      decideAttribution({
        existingReferral: null,
        promotionCodePartnerId: "ptr_suspended",
        click: click("ptr_click", 2),
        partners,
        occurredAt,
      }),
    ).toMatchObject({ kind: "new", partnerId: "ptr_click", source: "click" });
  });

  it("does not create new referrals for suspended, pending or unknown partners", () => {
    for (const partnerId of ["ptr_suspended", "ptr_pending", "ptr_unknown"]) {
      expect(
        decideAttribution({
          existingReferral: null,
          promotionCodePartnerId: null,
          click: click(partnerId, 1),
          partners,
          occurredAt,
        }),
      ).toEqual({ kind: "none", reason: "partner_not_active" });
    }
  });

  it("returns none without any signal", () => {
    expect(
      decideAttribution({
        existingReferral: null,
        promotionCodePartnerId: null,
        click: null,
        partners,
        occurredAt,
      }),
    ).toEqual({ kind: "none", reason: "no_signal" });
  });
});

describe("canEarnFromExistingReferral", () => {
  it("lets approved and suspended partners keep earning on attributed customers", () => {
    expect(canEarnFromExistingReferral("approved")).toBe(true);
    expect(canEarnFromExistingReferral("suspended")).toBe(true);
    expect(canEarnFromExistingReferral("rejected")).toBe(false);
    expect(canEarnFromExistingReferral("pending")).toBe(false);
  });
});

describe("click ids", () => {
  it("creates ids that parse back", () => {
    const id = createClickId();
    expect(id).toMatch(/^clk_[0-9a-f]{32}$/);
    expect(parseClickId(id)).toBe(id);
  });

  it("rejects anything else, so foreign client_reference_id values are ignored", () => {
    for (const value of [
      null,
      undefined,
      "",
      "user_42",
      "clk_123",
      "CLK_0123456789ABCDEF0123456789ABCDEF",
    ]) {
      expect(parseClickId(value)).toBeNull();
    }
  });
});
