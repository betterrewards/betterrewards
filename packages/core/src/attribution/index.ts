import { createId, isId } from "../shared/ids";
import { DAY_MS } from "../shared/time";

export type PartnerStatus = "pending" | "approved" | "rejected" | "suspended";

export type AttributionPartner = {
  status: PartnerStatus;
  /** The partner's program attribution window. */
  attributionWindowDays: number;
};

export type ClickReference = { clickId: string; partnerId: string; createdAt: Date };

export type AttributionDecision =
  | { kind: "existing"; referralId: string; partnerId: string }
  | {
      kind: "new";
      partnerId: string;
      source: "promotion_code" | "click";
      clickId: string | null;
    }
  | { kind: "none"; reason: "no_signal" | "partner_not_active" | "click_outside_window" };

export const CLICK_ID_PREFIX = "clk";

/** Server-issued, random, stored in Postgres: the click time is ours, so it cannot be relabeled. */
export function createClickId(): string {
  return createId(CLICK_ID_PREFIX);
}

/** Accepts only our own click ids; any other client_reference_id / metadata value is ignored. */
export function parseClickId(value: unknown): string | null {
  return isId(value, CLICK_ID_PREFIX) ? value : null;
}

/** New referrals are only created for approved partners. */
export function canTakeNewReferrals(status: PartnerStatus | undefined): boolean {
  return status === "approved";
}

/**
 * Already-attributed customers keep earning for suspended partners (suspension stops new
 * attribution only). Rejected or pending partners earn nothing.
 */
export function canEarnFromExistingReferral(status: PartnerStatus | undefined): boolean {
  return status === "approved" || status === "suspended";
}

/**
 * Single-touch attribution for a payment or checkout.
 * 1. A customer that already has a referral keeps it (renewals attribute without a cookie).
 * 2. Otherwise a mapped promotion code wins over a click.
 * 3. A click counts only inside the partner's attribution window.
 */
export function decideAttribution(input: {
  existingReferral: { referralId: string; partnerId: string } | null;
  promotionCodePartnerId: string | null;
  click: ClickReference | null;
  partners: ReadonlyMap<string, AttributionPartner>;
  occurredAt: Date;
}): AttributionDecision {
  if (input.existingReferral) {
    return { kind: "existing", ...input.existingReferral };
  }

  const codePartner = input.promotionCodePartnerId
    ? input.partners.get(input.promotionCodePartnerId)
    : undefined;
  if (input.promotionCodePartnerId && canTakeNewReferrals(codePartner?.status)) {
    return {
      kind: "new",
      partnerId: input.promotionCodePartnerId,
      source: "promotion_code",
      clickId: null,
    };
  }

  if (input.click) {
    const partner = input.partners.get(input.click.partnerId);
    if (!partner || !canTakeNewReferrals(partner.status)) {
      return { kind: "none", reason: "partner_not_active" };
    }
    const age = input.occurredAt.getTime() - input.click.createdAt.getTime();
    if (age > partner.attributionWindowDays * DAY_MS) {
      return { kind: "none", reason: "click_outside_window" };
    }
    return {
      kind: "new",
      partnerId: input.click.partnerId,
      source: "click",
      clickId: input.click.clickId,
    };
  }

  return input.promotionCodePartnerId
    ? { kind: "none", reason: "partner_not_active" }
    : { kind: "none", reason: "no_signal" };
}
