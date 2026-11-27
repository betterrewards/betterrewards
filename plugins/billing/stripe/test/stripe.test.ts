import { describe, expect, it } from "vitest";
import { readClickId, referralMetadata, withReferral } from "../src/index";

const clickId = "clk_0123456789abcdef0123456789abcdef";

describe("@betterrewards/stripe helpers", () => {
  it("reads the click id cookie and ignores anything else", () => {
    expect(readClickId(`theme=dark; br_click=${clickId}; other=1`)).toBe(clickId);
    expect(readClickId("br_click=not-a-click")).toBeNull();
    expect(readClickId(undefined)).toBeNull();
  });

  it("builds customer metadata for signup", () => {
    expect(referralMetadata(clickId)).toEqual({ br_click_id: clickId });
    expect(referralMetadata(null)).toEqual({});
  });

  it("adds the reference to Checkout Session params without overwriting yours", () => {
    expect(withReferral({ mode: "subscription", metadata: { plan: "pro" } }, clickId)).toEqual({
      mode: "subscription",
      client_reference_id: clickId,
      metadata: { plan: "pro", br_click_id: clickId },
      subscription_data: { metadata: { br_click_id: clickId } },
    });
    expect(withReferral({ mode: "payment", client_reference_id: "user_1" }, clickId)).toMatchObject(
      {
        client_reference_id: "user_1",
        metadata: { br_click_id: clickId },
      },
    );
    const params = { mode: "payment" };
    expect(withReferral(params, null)).toBe(params);
  });
});
