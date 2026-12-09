/**
 * Discount codes kept in the billing provider that takes web payments: a program's coupon and
 * each partner's promotion code. Core services (programs, partners, codes, account lifecycle)
 * depend on this port only; a billing connector provides it (`promotionCodes` in
 * `connector.ts`), so they never name a provider. Null wherever no connected provider offers it.
 */
export interface PromotionCodeIssuer {
  createCoupon(input: {
    name: string;
    percentOff: number;
    duration: "once" | "forever" | "repeating";
    durationInMonths: number | null;
    /** Limits the discount to these catalog products. Empty = every product. */
    appliesToProducts: readonly string[];
  }): Promise<string>;
  createPromotionCode(input: {
    couponId: string;
    code: string;
    metadata: Record<string, string>;
  }): Promise<{ id: string; code: string }>;
  setPromotionCodeActive(id: string, active: boolean): Promise<void>;
  /** Whether an active promotion code with this text exists (case-insensitive). */
  isPromotionCodeTaken(code: string): Promise<boolean>;
  retrievePromotionCode(id: string): Promise<{ id: string; code: string; couponId: string } | null>;
  /** Whether the code is on; null if it no longer exists. Needs read access only. */
  promotionCodeActive(id: string): Promise<boolean | null>;
}
