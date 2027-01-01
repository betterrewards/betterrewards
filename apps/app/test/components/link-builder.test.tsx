import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LinkBuilder, ShareKit } from "~/components/link-builder";
import { renderWithIntl } from "./render";

const BASE = "https://www.saas.example.com?via=alice";

describe("LinkBuilder", () => {
  it("builds the partner's link to another page, tagged with a channel", async () => {
    const { user } = renderWithIntl(<LinkBuilder via={BASE} />);
    const built = screen.getByTestId("built-link");
    expect(built).toHaveTextContent("https://www.saas.example.com?via=alice");

    await user.type(screen.getByRole("textbox", { name: "Page" }), "/pricing");
    await user.type(screen.getByRole("textbox", { name: /Channel tag/ }), "YouTube");
    expect(screen.getByTestId("built-link")).toHaveTextContent(
      "https://www.saas.example.com/pricing?via=alice&br_ch=youtube",
    );
  });

  it("refuses a page on another site", async () => {
    const { user } = renderWithIntl(<LinkBuilder via={BASE} />);
    await user.type(
      screen.getByRole("textbox", { name: "Page" }),
      "https://elsewhere.example.com/",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Use a page on the product's own site.");
    // The plain link stays: it works as it is.
    expect(screen.getByTestId("built-link")).toHaveTextContent(BASE);
  });

  it("refuses a channel tag with other characters", async () => {
    const { user } = renderWithIntl(<LinkBuilder via={BASE} />);
    await user.type(screen.getByRole("textbox", { name: /Channel tag/ }), "my channel!");
    expect(screen.getByRole("alert")).toHaveTextContent("Use letters, digits, - and _.");
  });

  it("offers the short link first, and the full link for what it cannot do", async () => {
    const { user } = renderWithIntl(
      <LinkBuilder
        via={BASE}
        short="https://go.example.com/alice"
        shortLinkApps={["ios", "android"]}
      />,
    );
    expect(screen.getByTestId("built-link")).toHaveTextContent("https://go.example.com/alice");
    expect(screen.getByText(/^On iPhone and Android, this link leads to the app/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Share on X" })).toHaveAttribute(
      "href",
      expect.stringContaining(encodeURIComponent("https://go.example.com/alice")),
    );

    await user.type(screen.getByRole("textbox", { name: "Page" }), "/pricing");
    expect(screen.getByTestId("built-link")).toHaveTextContent(
      "https://www.saas.example.com/pricing?via=alice",
    );
    expect(screen.getByText(/this is your full link/)).toBeVisible();
    expect(screen.queryByText(/leads to the app/)).toBeNull();
  });

  it("says nothing about the app when the short link opens the website", () => {
    renderWithIntl(<LinkBuilder via={BASE} short="https://go.example.com/alice" />);
    expect(screen.queryByText(/leads to the app/)).toBeNull();
  });
});

type KitProps = Pick<Parameters<typeof ShareKit>[0], "discountPercent" | "platforms">;
const kit = (props: KitProps) =>
  renderWithIntl(<ShareKit product="Lumen" link={BASE} code="alice" {...props} />);

describe("ShareKit", () => {
  it("puts the code in the caption only where a buyer can enter it", () => {
    // Web only and no discount: there is nowhere to type it, so only the link earns.
    const web = kit({ discountPercent: null, platforms: ["web"] });
    expect(screen.getByTestId("share-caption")).not.toHaveTextContent("ALICE");
    web.unmount();
    const discount = kit({ discountPercent: 10, platforms: ["web"] });
    expect(screen.getByTestId("share-caption")).toHaveTextContent("ALICE");
    discount.unmount();
    kit({ discountPercent: null, platforms: ["ios"] });
    expect(screen.getByTestId("share-caption")).toHaveTextContent("ALICE");
  });

  it("says that app purchases count, and how the code works there", () => {
    const both = kit({ discountPercent: 20, platforms: ["web", "ios", "android"] });
    expect(screen.getByText(/at checkout for the discount, or in the app/)).toBeVisible();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Website",
      "iOS app",
      "Android app",
    ]);
    expect(screen.getByText(/Give the link and the code together/)).toBeVisible();
    both.unmount();

    const app = kit({ discountPercent: null, platforms: ["ios"] });
    expect(screen.queryByText(/On the website/)).toBeNull();
    app.unmount();

    // Sold on the web only: nothing about an app.
    kit({ discountPercent: 20, platforms: ["web"] });
    expect(screen.queryByText(/in the app/)).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });
});
