import { describe, expect, it } from "vitest";
import { productSnapshotFromSettings } from "~/server/services/network";

const APP_URL = "https://rewards.acme.example";

describe("product snapshot for the network", () => {
  it("sends the Settings product fields, falling back to the instance host for the name", () => {
    expect(
      productSnapshotFromSettings(
        {
          businessName: " Acme Analytics ",
          websiteUrl: "https://www.acme.example",
          logoUrl: null,
          about: "",
        },
        APP_URL,
      ),
    ).toEqual({
      name: "Acme Analytics",
      websiteUrl: "https://www.acme.example",
      logoUrl: null,
      about: null,
    });
    expect(productSnapshotFromSettings(undefined, APP_URL).name).toBe("rewards.acme.example");
  });

  it("names the Settings fields to fix instead of failing with a validation error", () => {
    expect(() =>
      productSnapshotFromSettings(
        { businessName: "x".repeat(81), websiteUrl: "http://www.acme.example", logoUrl: null },
        APP_URL,
      ),
    ).toThrow("Fix Product name, Website in Settings before connecting to the network.");
  });
});
