import { CLICK_METADATA_KEY } from "@betterrewards/core";
import { describe, expect, it } from "vitest";
import { clickIdFromMetadata } from "~/server/billing/web/attribution";

const CLICK = "clk_0123456789abcdef0123456789abcdef";

describe("web attribution helpers", () => {
  it("reads our click id from a checkout's metadata/custom data", () => {
    expect(clickIdFromMetadata({ [CLICK_METADATA_KEY]: CLICK })).toBe(CLICK);
    expect(clickIdFromMetadata({ [CLICK_METADATA_KEY]: CLICK, other: "x" })).toBe(CLICK);
  });

  it("ignores missing, malformed or foreign metadata values", () => {
    expect(clickIdFromMetadata(null)).toBeNull();
    expect(clickIdFromMetadata("string")).toBeNull();
    expect(clickIdFromMetadata([CLICK])).toBeNull();
    expect(clickIdFromMetadata({})).toBeNull();
    expect(clickIdFromMetadata({ [CLICK_METADATA_KEY]: "clk_short" })).toBeNull();
    expect(clickIdFromMetadata({ [CLICK_METADATA_KEY]: 42 })).toBeNull();
    expect(clickIdFromMetadata({ other: CLICK })).toBeNull();
  });
});
