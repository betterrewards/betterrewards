import { describe, expect, it } from "vitest";
import { joinPageUrl, partnerViaLink, withHttps } from "~/lib/links";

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

describe("joinPageUrl", () => {
  const app = "https://rewards.example.com";

  it("ends with what the owner typed, as it is saved", () => {
    expect(joinPageUrl(app, " Partners ", "Pro")).toBe(`${app}/join/partners`);
  });

  it("falls back to the program name, as the server does", () => {
    expect(joinPageUrl(app, "", "Café Pro")).toBe(`${app}/join/cafe-pro`);
    expect(joinPageUrl(app, "", "推广计划")).toBe(`${app}/join/program`);
  });
});

describe("partnerViaLink", () => {
  it("omits the bare root slash before ?via= while keeping explicit paths", () => {
    expect(partnerViaLink("https://podwise.ai", "hardhacker")).toBe(
      "https://podwise.ai?via=hardhacker",
    );
    expect(partnerViaLink("https://podwise.ai/", "hardhacker")).toBe(
      "https://podwise.ai?via=hardhacker",
    );
    expect(partnerViaLink("https://podwise.ai/pricing", "hardhacker")).toBe(
      "https://podwise.ai/pricing?via=hardhacker",
    );
    expect(partnerViaLink("https://podwise.ai/?plan=pro#top", "hardhacker")).toBe(
      "https://podwise.ai?plan=pro&via=hardhacker#top",
    );
  });
});
