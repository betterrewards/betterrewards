import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BrandLogoField } from "~/components/brand-logo-field";
import { renderWithIntl } from "./render";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useRouter: () => ({ invalidate: vi.fn<() => Promise<void>>(async () => {}) }),
    getRouteApi: () => ({
      useRouteApi: () => ({ useLoaderData: () => undefined }),
      useLoaderData: () => undefined,
    }),
  };
});

vi.mock("sonner", () => ({
  toast: { error: vi.fn<(msg: string) => void>(), success: vi.fn<(msg: string) => void>() },
}));

describe("BrandLogoField", () => {
  it("shows the upload affordance and no remove button without a logo", () => {
    renderWithIntl(
      <BrandLogoField id="logo" value="" onChange={vi.fn<(next: string) => void>()} />,
    );
    expect(screen.getByRole("button", { name: /③|Upload|logo/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/i })).not.toBeInTheDocument();
  });

  it("reveals the URL input from the use-a-link toggle", async () => {
    const onChange = vi.fn<(next: string) => void>();
    const { user } = renderWithIntl(<BrandLogoField id="logo" value="" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /link|URL/i }));
    const input = screen.getByPlaceholderText("https://acme.com/logo.png");
    fireEvent.change(input, { target: { value: "https://acme.com/logo.png" } });
    expect(onChange.mock.calls.at(-1)?.[0]).toBe("https://acme.com/logo.png");
  });

  it("removes an unmanaged URL logo locally without a network call", async () => {
    const onChange = vi.fn<(next: string) => void>();
    const { user } = renderWithIntl(
      <BrandLogoField id="logo" value="https://acme.com/logo.png" onChange={onChange} />,
    );
    await user.click(screen.getByRole("button", { name: /Remove/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("disables the controls when disabled, and hides the URL toggle", () => {
    renderWithIntl(
      <BrandLogoField id="logo" value="" onChange={vi.fn<(next: string) => void>()} disabled />,
    );
    expect(screen.getByRole("button", { name: /Upload|logo/i })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /link|URL/i })).not.toBeInTheDocument();
  });
});
