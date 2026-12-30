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

// An App Store page, as much of it as is read.
const shot = (name: string) => ({
  screenshot: { template: `https://is1-ssl.mzstatic.com/${name}.png/{w}x{h}{c}.{f}` },
});
const page = (app: object, items: object[]) => `<!doctype html><html><head>
  <script id="organization" type="application/ld+json">{"@type":"Organization","name":"App Store"}</script>
  <script id=software-application type="application/ld+json">${JSON.stringify({ "@type": "SoftwareApplication", ...app })}</script>
  </head><body><script type="application/json" id="serialized-server-data">${JSON.stringify({
    data: [{ data: { shelfMapping: { product_media_phone_: { items } } } }],
  })}</script></body></html>`;

const image = "https://is1-ssl.mzstatic.com/image/thumb/icon.png";
const app = {
  name: "Acme: Habit Tracker",
  image: `${image}/1200x630wa.png`,
  genre: ["Health & Fitness", "Lifestyle"],
  author: { "@type": "Organization", name: "Acme Inc." },
  aggregateRating: { ratingValue: 4.8, reviewCount: 84 },
};
const found = {
  trackName: "Acme: Habit Tracker",
  sellerName: "Acme Inc.",
  primaryGenreName: "Health & Fitness",
  artworkUrl512: "https://is1-ssl.mzstatic.com/icon512.png",
  averageUserRating: 4.8,
  userRatingCount: 12345,
  screenshotUrls: ["https://is1-ssl.mzstatic.com/old.png"],
};
/** Apple, answering for the page and the lookup; it notes what it was asked. */
const apple = (answers: { page: (url: string) => Response; lookup: () => Response }) => {
  const asked: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = urlOf(input);
    asked.push(url);
    return url.includes("itunes.apple.com") ? answers.lookup() : answers.page(url);
  };
  return { asked, fetch };
};
const lookup = () => json({ results: [found] });
/** A page whose drawing data moved, so only what it tells search engines can be read. */
const changed = () =>
  new Response(page({ name: "Acme" }, [shot("1")]).replace("shelfMapping", "renamed"));

describe("the App Store listing", () => {
  it("reads the app's public page, trying other storefronts when one does not sell it", async () => {
    const { asked, fetch } = apple({
      page: (url) =>
        url.includes("/us/")
          ? new Response("Not found", { status: 404 })
          : new Response(page(app, [shot("1"), shot("2"), { video: {} }])),
      lookup,
    });
    expect(await fetchAppStoreListing("1234567890", { fetch })).toEqual({
      name: "Acme: Habit Tracker",
      developer: "Acme Inc.",
      category: "Health & Fitness",
      iconUrl: `${image}/512x512bb.png`,
      rating: 4.8,
      ratingCount: 84,
      screenshots: [
        "https://is1-ssl.mzstatic.com/1.png/400x800bb.jpg",
        "https://is1-ssl.mzstatic.com/2.png/400x800bb.jpg",
      ],
    });
    // The lookup, whose screenshots can be older, is not asked.
    expect(asked).toEqual([
      "https://apps.apple.com/us/app/id1234567890",
      "https://apps.apple.com/gb/app/id1234567890",
    ]);

    await expect(
      fetchAppStoreListing("1", {
        fetch: apple({ page: () => new Response(null, { status: 404 }), lookup: () => json({}) })
          .fetch,
      }),
    ).rejects.toMatchObject({ code: "app_not_found" });
  });

  it("asks the lookup where the page cannot be read", async () => {
    const listing = {
      name: "Acme: Habit Tracker",
      developer: "Acme Inc.",
      category: "Health & Fitness",
      iconUrl: "https://is1-ssl.mzstatic.com/icon512.png",
      rating: 4.8,
      ratingCount: 12345,
      screenshots: ["https://is1-ssl.mzstatic.com/old.png"],
    };
    for (const unreadable of [
      () => new Response(null, { status: 503 }),
      () => new Response("<html></html>"),
      () => {
        throw new TypeError("network");
      },
    ]) {
      const { fetch } = apple({ page: unreadable, lookup });
      expect(await fetchAppStoreListing("1", { fetch })).toEqual(listing);
    }

    // Neither answers: the owner sees both statuses.
    await expect(
      fetchAppStoreListing("1", {
        fetch: apple({
          page: () => new Response(null, { status: 503 }),
          lookup: () => new Response(null, { status: 403 }),
        }).fetch,
      }),
    ).rejects.toMatchObject({
      code: "lookup_failed",
      message: "App Store page 503, lookup 403",
    });
  });

  it("completes a page whose drawing data changed with the lookup's screenshots", async () => {
    const bare = {
      name: "Acme",
      developer: null,
      category: null,
      iconUrl: null,
      rating: null,
      ratingCount: null,
    };
    const both = apple({ page: changed, lookup });
    expect(await fetchAppStoreListing("1", both)).toEqual({
      ...bare,
      screenshots: ["https://is1-ssl.mzstatic.com/old.png"],
    });
    // Without the lookup it is still a listing.
    const refused = apple({ page: changed, lookup: () => new Response(null, { status: 403 }) });
    expect(await fetchAppStoreListing("1", refused)).toEqual({ ...bare, screenshots: [] });
  });

  it("calls fetch without a receiver, as Cloudflare Workers require", async () => {
    const listing = await fetchAppStoreListing("1234567890", {
      fetch: async function (this: unknown) {
        if (this !== undefined) throw new TypeError("Illegal invocation");
        return new Response(page({ name: "Acme" }, [shot("1")]));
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
