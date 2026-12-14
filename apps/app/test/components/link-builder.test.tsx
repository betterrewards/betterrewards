import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LinkBuilder } from "~/components/link-builder";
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
