import { describe, expect, it } from "vitest";
import { DODO_PROVIDER } from "../src/index";

describe("@betterrewards/dodo", () => {
  it("names its provider", () => {
    expect(DODO_PROVIDER).toBe("dodo");
  });
});
