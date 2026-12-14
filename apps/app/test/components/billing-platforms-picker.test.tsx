import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import { saveBillingPlatformsFn } from "~/server/fns/providers";
import { renderWithIntl } from "./render";

// The server function is the component's boundary; the router only reloads data after a save.
vi.mock("~/server/fns/providers", () => ({
  saveBillingPlatformsFn: vi.fn<typeof saveBillingPlatformsFn>(),
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));

const save = vi.mocked(saveBillingPlatformsFn);

describe("BillingPlatformsPicker", () => {
  beforeEach(() => {
    save.mockReset();
  });

  it("saves only once the selection changes, in the platforms' order", async () => {
    save.mockResolvedValue({ ok: true, platforms: ["web", "ios"] });
    const { user } = renderWithIntl(
      <BillingPlatformsPicker provider="stripe" platforms={["web"]} canEdit />,
    );
    const saveButton = screen.getByRole("button", { name: "Save platforms" });
    expect(screen.getByRole("checkbox", { name: "Web" })).toBeChecked();
    expect(saveButton).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: "iOS" }));
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);
    expect(save).toHaveBeenCalledWith({ data: { provider: "stripe", platforms: ["web", "ios"] } });
  });

  it("will not save an empty selection, and says why", async () => {
    const { user } = renderWithIntl(
      <BillingPlatformsPicker provider="revenuecat" platforms={["ios"]} canEdit />,
    );
    await user.click(screen.getByRole("checkbox", { name: "iOS" }));
    expect(screen.getByText("Choose at least one platform.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save platforms" })).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
  });

  it("is read-only for someone who may not edit", () => {
    renderWithIntl(
      <BillingPlatformsPicker provider="stripe" platforms={["web"]} canEdit={false} />,
    );
    for (const name of ["Web", "iOS", "Android"]) {
      expect(screen.getByRole("checkbox", { name })).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Save platforms" })).toBeDisabled();
  });
});
