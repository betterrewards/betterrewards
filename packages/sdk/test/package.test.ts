import { describe, expect, it } from "vitest";
import * as mod from "../src/index";

describe("@better-rewards/sdk", () => {
  it("loads", () => {
    expect(Object.keys(mod).length).toBeGreaterThan(0);
  });
});
