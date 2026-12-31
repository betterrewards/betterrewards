import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InstallGuide, type InstallGuideData } from "~/components/install-guide";
import { renderWithIntl } from "./render";

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
}));

const guide = (overrides: Partial<InstallGuideData>): InstallGuideData => ({
  appUrl: "https://partners.acme.example.com",
  checkCode: "check",
  verifiedAt: null,
  verifiedOrigin: null,
  attributionVerifiedAt: null,
  landingUrl: "https://acme.example.com",
  legacyParams: [],
  outboundDomains: [],
  webProviders: ["waffo"],
  codeSaleDone: false,
  ...overrides,
});

describe("InstallGuide", () => {
  it("says before the choice that Waffo Pancake's product links need a discount code", async () => {
    const { user } = renderWithIntl(<InstallGuide data={guide({})} framed />);
    expect(screen.getByRole("tab", { name: "Custom Waffo Pancake Checkout" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("4. Check that payments carry the click")).toBeInTheDocument();

    await user.click(
      screen.getByRole("tab", { name: "Waffo Pancake product links Needs a discount code" }),
    );
    expect(screen.getByText(/product links cannot carry the click/)).toBeInTheDocument();
    expect(screen.getByText(/url\.searchParams\.set\("discount_code"/)).toBeInTheDocument();
    // A test click never comes back from a product link, so step 4 asks for a sale with a code.
    expect(screen.getByText("4. Check that a code credits the partner")).toBeInTheDocument();
    expect(screen.getByTestId("attribution-status")).toHaveTextContent(
      "No sale with a partner's code yet.",
    );
  });

  it("shows a sale credited by code as working", async () => {
    const { user } = renderWithIntl(<InstallGuide data={guide({ codeSaleDone: true })} framed />);
    await user.click(screen.getByRole("tab", { name: /product links/ }));
    expect(screen.getByTestId("attribution-status")).toHaveTextContent("Working");
  });

  it("does not ask for a code where links carry the click", () => {
    renderWithIntl(<InstallGuide data={guide({ webProviders: ["stripe"] })} framed />);
    expect(screen.queryByText("Needs a discount code")).not.toBeInTheDocument();
  });
});
