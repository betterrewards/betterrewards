import { describe, expect, it, vi } from "vitest";

// The head is all this tests; the server functions behind the loader are never called.
vi.mock("~/server/fns/session", () => ({
  getBrand: async () => null,
  getHostingEnv: async () => null,
}));
vi.mock("~/i18n/locale", () => ({ getLocale: async () => "en" }));

const { Route } = await import("~/routes/__root");

type HeadInput = Parameters<NonNullable<typeof Route.options.head>>[0];

const LOGO = "https://acme.example.com/logo.png";
const DEFAULT_ICON = { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" };

/** The page's tab icon; only the loader data matters to this head. */
async function icon(loaderData: unknown) {
  const { links } = await Route.options.head!({ loaderData } as unknown as HeadInput);
  return links?.filter((link) => link?.rel === "icon");
}

describe("the browser tab icon", () => {
  it("is the company's logo once there is one", async () => {
    const hosting = { customFavicon: true };
    expect(await icon({ brand: { logoUrl: LOGO }, hosting })).toEqual([
      { rel: "icon", href: LOGO },
    ]);
    expect(await icon({ brand: { logoUrl: null }, hosting })).toEqual([DEFAULT_ICON]);
  });

  it("stays the default where the hosting plan keeps it", async () => {
    const hosting = { customFavicon: false };
    expect(await icon({ brand: { logoUrl: LOGO }, hosting })).toEqual([DEFAULT_ICON]);
  });

  it("is the default when the root loader failed", async () => {
    expect(await icon(undefined)).toEqual([DEFAULT_ICON]);
  });
});
