import { describe, expect, it, vi } from "vitest";

vi.mock("~/server/fns/portal", () => ({ getJoinPage: async () => null }));

const { Route } = await import("~/routes/join/$slug");

type HeadInput = Parameters<NonNullable<typeof Route.options.head>>[0];
type JoinData = NonNullable<HeadInput["loaderData"]>;

const head = (loaderData: JoinData | undefined) =>
  Route.options.head!({ loaderData } as unknown as HeadInput);

describe("the join page's head", () => {
  it("uses the company tagline without duplicating the commission rate and includes image metadata", async () => {
    const data = {
      program: {
        name: "Podwise Partner Program",
        description: null,
        rateType: "percent",
        rateBps: 2000,
        rateAmount: null,
        rateCurrency: null,
        listed: true,
      },
      company: {
        name: "Podwise",
        tagline: "Understand more of every podcast, and remember it",
        logoUrl: "https://podwise.betterrewards.network/api/brand/logo",
      },
      images: [
        {
          id: "img_1",
          url: "https://podwise.betterrewards.network/api/brand/images/img_1?v=abc",
          width: 1270,
          height: 760,
          caption: null,
        },
      ],
    } as unknown as JoinData;

    const { meta } = await head(data);
    expect(meta).toContainEqual({
      property: "og:description",
      content: "Earn 20% commission. Understand more of every podcast, and remember it",
    });
    expect(meta).toContainEqual({
      property: "og:image",
      content: "https://podwise.betterrewards.network/api/brand/images/img_1?v=abc",
    });
    expect(meta).toContainEqual({ property: "og:image:width", content: "1270" });
    expect(meta).toContainEqual({ property: "og:image:height", content: "760" });
    expect(meta).toContainEqual({
      name: "twitter:image",
      content: "https://podwise.betterrewards.network/api/brand/images/img_1?v=abc",
    });
    expect(meta).toContainEqual({ name: "twitter:card", content: "summary_large_image" });
  });

  it("does not repeat the commission rate when neither description nor tagline is set", async () => {
    const data = {
      program: {
        name: "Podwise Partner Program",
        description: null,
        rateType: "percent",
        rateBps: 2000,
        rateAmount: null,
        rateCurrency: null,
        listed: true,
      },
      company: { name: "Podwise", tagline: null, logoUrl: null },
      images: [],
    } as unknown as JoinData;

    const { meta } = await head(data);
    expect(meta).toContainEqual({
      property: "og:description",
      content: "Earn 20% commission as a Podwise Partner Program partner.",
    });
  });
});
