import { describe, expect, it } from "vitest";
import { withHttps } from "~/lib/links";

describe("withHttps", () => {
  it("completes an address as people type it and leaves the rest alone", () => {
    expect(withHttps(" youtube.com/@ada ")).toBe("https://youtube.com/@ada");
    expect(withHttps("https://ada.example")).toBe("https://ada.example");
    expect(withHttps("http://ada.example")).toBe("http://ada.example");
    expect(withHttps("  ")).toBe("");
    // A script address does not become one that runs: it is a host name now, and not a valid one.
    expect(() => new URL(withHttps("javascript:alert(1)"))).toThrow("Invalid URL");
  });
});
