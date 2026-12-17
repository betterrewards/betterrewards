import { describe, expect, it } from "vitest";
import { POLAR_PROVIDER } from "../src/index";

describe("@betterrewards/polar", () => {
  it("names its provider", () => {
    expect(POLAR_PROVIDER).toBe("polar");
  });
});
