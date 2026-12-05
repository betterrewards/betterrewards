// How the app link page words a program's customer discount: the same terms the program gives
// on the web (Stripe coupon), which the owner mirrors in App Store Connect and Google Play.

export type ReferralDiscount = {
  /** e.g. 20 for 20% off. */
  percentOff: number;
  duration: "once" | "forever" | "repeating";
  /** For "repeating": how many months. */
  months: number | null;
};

/** 20 → "8 折", 25 → "7.5 折". */
function zhe(percent: number): string {
  const value = Math.round((100 - percent) * 10) / 100;
  return `${Number.isInteger(value) ? value : value.toFixed(1).replace(/0$/, "")} 折`;
}

const percentText = (value: number) =>
  `${Number.isInteger(value) ? value : value.toFixed(1).replace(/\.0$/, "")}%`;

/**
 * "20% off your first payment" / "首期 8 折", "20% off your first 3 months" / "前 3 个月 8 折",
 * "20% off every payment" / "永久 8 折".
 */
export function describeDiscount(discount: ReferralDiscount, locale: "en" | "zh"): string {
  const { percentOff, duration } = discount;
  const months = discount.months ?? 1;
  if (locale === "zh") {
    const off = zhe(percentOff);
    if (duration === "forever") return `永久 ${off}`;
    if (duration === "repeating") return months === 1 ? `首月 ${off}` : `前 ${months} 个月 ${off}`;
    return `首期 ${off}`;
  }
  const off = `${percentText(percentOff)} off`;
  if (duration === "forever") return `${off} every payment`;
  if (duration === "repeating") {
    return months === 1 ? `${off} your first month` : `${off} your first ${months} months`;
  }
  return `${off} your first payment`;
}
