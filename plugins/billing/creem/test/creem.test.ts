import { describe, expect, it } from "vitest";
import { CREEM_PROVIDER } from "../src/index";

describe("@betterrewards/creem", () => {
  it("names its provider", () => {
    expect(CREEM_PROVIDER).toBe("creem");
  });
});
