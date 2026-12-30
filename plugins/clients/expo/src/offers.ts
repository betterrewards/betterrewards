import type { MobilePlatform, PartnerOffer, Referral } from "./types.js";

/**
 * What to sell a referred customer in place of `productId`, from the referral's `mobileOffers`:
 * the offer for that product, else the program's one offer or the owner's own. Null = the
 * regular product at the regular price.
 */
export function partnerOfferFor(
  referral: Referral | null,
  platform: MobilePlatform,
  asked: { productId: string; basePlanId?: string },
): PartnerOffer | null {
  const offers = referral?.mobileOffers;
  if (!offers) return null;
  const productId = asked.productId.trim();
  const basePlanId = asked.basePlanId?.trim() || null;

  if (platform === "ios") {
    const other =
      offers.appStore?.find((offer) => offer.productId === productId)?.referralProductId ??
      offers.appStoreOfferId;
    return other ? { productId: other, basePlanId: null, offerId: null } : null;
  }

  const isAsked = (offer: { productId: string; basePlanId: string }) =>
    offer.productId === productId && (!basePlanId || offer.basePlanId === basePlanId);
  const other = offers.googlePlayProducts?.find(isAsked);
  if (other) {
    return {
      productId: other.referralProductId,
      basePlanId: other.referralBasePlanId || null,
      offerId: null,
    };
  }
  const offer = offers.googlePlay?.find(isAsked);
  const offerId = offer?.offerId ?? offers.googlePlayOfferId;
  return offerId
    ? { productId, basePlanId: basePlanId ?? offer?.basePlanId ?? null, offerId }
    : null;
}
