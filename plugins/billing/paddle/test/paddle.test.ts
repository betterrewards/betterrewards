import { describe, expect, it } from "vitest";
import { PADDLE_PROVIDER } from "../src/index";

describe("@betterrewards/paddle", () => {
  it("names its provider", () => {
    expect(PADDLE_PROVIDER).toBe("paddle");
  });
});
