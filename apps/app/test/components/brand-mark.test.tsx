import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "./render";

const brand = { name: "", logoUrl: null as string | null };
vi.mock("@tanstack/react-router", () => ({
  getRouteApi: () => ({ useLoaderData: () => ({ brand }) }),
}));

const { BrandMark } = await import("~/components/brand");

describe("BrandMark", () => {
  beforeEach(() => Object.assign(brand, { name: "", logoUrl: null }));

  it("is the Better Rewards logo, in the colour mode's ink, until the owner has set a brand", () => {
    renderWithIntl(<BrandMark />);
    const logo = screen.getByRole("img", { name: "Better Rewards" });
    expect(logo).toHaveClass("text-brand-ink");
    expect([...logo.querySelectorAll("path")].map((path) => path.getAttribute("fill"))).toEqual([
      "currentColor",
      "currentColor",
    ]);
  });

  it("is the company's own name once there is one", () => {
    Object.assign(brand, { name: "Acme" });
    renderWithIntl(<BrandMark />);
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Better Rewards" })).toBeNull();
  });
});
