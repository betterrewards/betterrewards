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
  /**
   * Turns a code on or off. A provider whose codes cannot come back once off (Creem only lets a
   * discount be deleted) re-creates the code on `true` from its text and the program's coupon,
   * and returns the new provider id to record.
   */
  setPromotionCodeActive(
    id: string,
    active: boolean,
    code?: { code: string; couponId: string; metadata: Record<string, string> },
  ): Promise<void | { id: string }>;
  /** Whether an active promotion code with this text exists (case-insensitive). */
  isPromotionCodeTaken(code: string): Promise<boolean>;
  retrievePromotionCode(id: string): Promise<{ id: string; code: string; couponId: string } | null>;
  /**
   * The active codes with these texts (case-insensitive), by lower-cased text; a text without
   * one is absent. `couponId` is null when the code gives a discount we cannot record.
   */
  findPromotionCodes(
    codes: readonly string[],
  ): Promise<Map<string, { id: string; code: string; couponId: string | null }>>;
  /** Whether the code is on; null if it no longer exists. Needs read access only. */
  promotionCodeActive(id: string): Promise<boolean | null>;
}
