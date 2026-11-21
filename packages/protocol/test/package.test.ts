import { describe, expect, it } from "vitest";
import * as mod from "../src/index";

describe("@better-rewards/protocol", () => {
  it("loads", () => {
    expect(Object.keys(mod).length).toBeGreaterThan(0);
  });
});
