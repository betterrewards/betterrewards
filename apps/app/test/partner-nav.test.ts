import { describe, expect, it } from "vitest";
import { isPayoutReady } from "~/server/services/partner-nav";

describe("partner portal badges", () => {
  it("marks a payout ready once the payable balance reaches the minimum", () => {
    const minimums = { usd: 2500 };
    expect(isPayoutReady([{ currency: "usd", approved: 2500, processing: 0 }], minimums)).toBe(
      true,
    );
    expect(isPayoutReady([{ currency: "usd", approved: 2499, processing: 0 }], minimums)).toBe(
      false,
    );
  });

  it("does not count money already in a payout", () => {
    expect(isPayoutReady([{ currency: "usd", approved: 4000, processing: 4000 }], { usd: 0 })).toBe(
      false,
    );
    expect(
      isPayoutReady([{ currency: "usd", approved: 9000, processing: 4000 }], { usd: 5000 }),
    ).toBe(true);
  });

  it("is ready when any currency qualifies, and never on an empty balance", () => {
    expect(
      isPayoutReady(
        [
          { currency: "eur", approved: 100, processing: 0 },
          { currency: "usd", approved: 6000, processing: 0 },
        ],
        { eur: 5000, usd: 5000 },
      ),
    ).toBe(true);
    expect(isPayoutReady([{ currency: "usd", approved: 0, processing: 0 }], {})).toBe(false);
  });
});
