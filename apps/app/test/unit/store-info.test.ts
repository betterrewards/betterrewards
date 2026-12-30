import { describe, expect, it } from "vitest";
import { describeDiscount } from "~/lib/referral-discount";
import { fetchAppStoreListing } from "~/server/store-info/app-store";
import { storeProblem } from "~/server/store-info/errors";

const urlOf = (input: RequestInfo | URL) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the program's discount on the app link page", () => {
  it("words each kind of discount in English and Chinese", () => {
    const once = { percentOff: 20, duration: "once" as const, months: null };
    expect(describeDiscount(once, "en")).toBe("20% off your first payment");
    expect(describeDiscount(once, "zh")).toBe("首期 8 折");

    const three = { percentOff: 25, duration: "repeating" as const, months: 3 };
    expect(describeDiscount(three, "en")).toBe("25% off your first 3 months");
    expect(describeDiscount(three, "zh")).toBe("前 3 个月 7.5 折");

    const one = { percentOff: 50, duration: "repeating" as const, months: 1 };
    expect(describeDiscount(one, "en")).toBe("50% off your first month");
    expect(describeDiscount(one, "zh")).toBe("首月 5 折");

    const uneven = { percentOff: 12.5, duration: "once" as const, months: null };
    expect(describeDiscount(uneven, "en")).toBe("12.5% off your first payment");
    expect(describeDiscount(uneven, "zh")).toBe("首期 8.8 折");
  });
});

describe("the App Store listing", () => {
  it("reads the public listing, trying other storefronts when one does not sell the app", async () => {
    const asked: string[] = [];
    const listing = await fetchAppStoreListing("1234567890", {
      fetch: async (input) => {
        const url = urlOf(input);
        asked.push(new URL(url).searchParams.get("country") ?? "");
        if (url.includes("country=us")) return json({ resultCount: 0, results: [] });
        return json({
          resultCount: 1,
          results: [
            {
              trackName: "Acme: Habit Tracker",
              sellerName: "Acme Inc.",
              primaryGenreName: "Health & Fitness",
              artworkUrl512: "https://is1-ssl.mzstatic.com/icon512.png",
              averageUserRating: 4.8,
              userRatingCount: 12345,
              screenshotUrls: [
                "https://is1-ssl.mzstatic.com/1.png",
                "https://is1-ssl.mzstatic.com/2.png",
              ],
            },
          ],
        });
      },
    });
    expect(asked).toEqual(["us", "gb"]);
    expect(listing).toEqual({
      name: "Acme: Habit Tracker",
      developer: "Acme Inc.",
      category: "Health & Fitness",
      iconUrl: "https://is1-ssl.mzstatic.com/icon512.png",
      rating: 4.8,
      ratingCount: 12345,
      screenshots: ["https://is1-ssl.mzstatic.com/1.png", "https://is1-ssl.mzstatic.com/2.png"],
    });

    await expect(
      fetchAppStoreListing("1", { fetch: async () => json({ results: [] }) }),
    ).rejects.toMatchObject({ code: "app_not_found" });
  });

  it("calls fetch without a receiver, as Cloudflare Workers require", async () => {
    const listing = await fetchAppStoreListing("1234567890", {
      fetch: async function (this: unknown) {
        if (this !== undefined) throw new TypeError("Illegal invocation");
        return json({ results: [{ trackName: "Acme" }] });
      },
    });
    expect(listing.name).toBe("Acme");
  });

  it("names why a store could not be read", () => {
    expect(storeProblem(Object.assign(new Error("t"), { name: "TimeoutError" })).code).toBe(
      "timeout",
    );
    expect(storeProblem(new Error("boom"))).toEqual({ code: "failed", message: "boom" });
  });
});
