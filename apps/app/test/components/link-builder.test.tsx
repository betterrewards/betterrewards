import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LinkBuilder, ShareKit } from "~/components/link-builder";
import { renderWithIntl } from "./render";

const BASE = "https://www.saas.example.com/?via=alice";

describe("LinkBuilder", () => {
  it("builds the partner's link to another page, tagged with a channel", async () => {
    const { user } = renderWithIntl(<LinkBuilder baseLink={BASE} />);
    const built = screen.getByTestId("built-link");
    expect(built).toHaveTextContent("https://www.saas.example.com/?via=alice");

    await user.type(screen.getByRole("textbox", { name: "Page" }), "/pricing");
    await user.type(screen.getByRole("textbox", { name: /Channel tag/ }), "YouTube");
    expect(screen.getByTestId("built-link")).toHaveTextContent(
      "https://www.saas.example.com/pricing?via=alice&br_ch=youtube",
    );
  });

  it("refuses a page on another site", async () => {
    const { user } = renderWithIntl(<LinkBuilder baseLink={BASE} />);
    await user.type(
      screen.getByRole("textbox", { name: "Page" }),
      "https://elsewhere.example.com/",
    );
    expect(screen.getByText("Use a page on the product's own site.")).toBeVisible();
    expect(screen.queryByTestId("built-link")).not.toBeInTheDocument();
  });

  it("refuses a channel tag with other characters", async () => {
    const { user } = renderWithIntl(<LinkBuilder baseLink={BASE} />);
    await user.type(screen.getByRole("textbox", { name: /Channel tag/ }), "my channel!");
    expect(screen.getByText("Use letters, digits, - and _.")).toBeVisible();
  });
});

const kit = (props: { discountPercent: number | null; codeInApp: boolean }) =>
  renderWithIntl(<ShareKit product="Lumen" link={BASE} code="alice" {...props} />);

describe("ShareKit", () => {
  it("puts the code in the caption only where a buyer can enter it", () => {
    // Web only and no discount: there is nowhere to type it, so only the link earns.
    const web = kit({ discountPercent: null, codeInApp: false });
    expect(screen.getByTestId("share-caption")).not.toHaveTextContent("ALICE");
    web.unmount();
    const discount = kit({ discountPercent: 10, codeInApp: false });
    expect(screen.getByTestId("share-caption")).toHaveTextContent("ALICE");
    discount.unmount();
    kit({ discountPercent: null, codeInApp: true });
    expect(screen.getByTestId("share-caption")).toHaveTextContent("ALICE");
  });
});
