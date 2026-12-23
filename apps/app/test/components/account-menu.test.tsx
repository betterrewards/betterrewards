import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "~/components/account-menu";
import { renderWithIntl } from "./render";

const mocks = vi.hoisted(() => ({
  setLocale: vi.fn<(input: { data: { locale: string } }) => Promise<void>>(async () => undefined),
  signOut: vi.fn<() => Promise<void>>(async () => undefined),
  navigate: vi.fn<(options: { to: string }) => void>(),
  invalidate: vi.fn<() => void>(),
}));
vi.mock("~/i18n/locale", () => ({ setLocale: mocks.setLocale }));
vi.mock("~/lib/auth-client", () => ({ authClient: { signOut: mocks.signOut } }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: mocks.navigate, invalidate: mocks.invalidate }),
}));

async function openMenu() {
  const { user } = renderWithIntl(
    <AccountMenu label="Pat" detail="Partner account" name="Pat" email="pat@example.net" />,
  );
  await user.click(screen.getByRole("button", { name: /Pat/ }));
  return { user, menu: within(screen.getByRole("menu")) };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  document.documentElement.className = "";
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

describe("AccountMenu", () => {
  it("names the signed-in person", async () => {
    const { menu } = await openMenu();
    expect(menu.getByText("pat@example.net")).toBeVisible();
  });

  it("changes the theme and stays open", async () => {
    const { user, menu } = await openMenu();
    expect(menu.getByRole("menuitemradio", { name: "System" })).toBeChecked();

    await user.click(menu.getByRole("menuitemradio", { name: "Dark" }));
    expect(menu.getByRole("menuitemradio", { name: "Dark" })).toBeChecked();
    expect(document.documentElement).toHaveClass("dark");
    expect(window.localStorage.getItem("theme")).toBe("dark");

    await user.click(menu.getByRole("menuitemradio", { name: "Light" }));
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("saves the language", async () => {
    const { user, menu } = await openMenu();
    expect(menu.getByRole("menuitemradio", { name: "English" })).toBeChecked();
    await user.click(menu.getByRole("menuitemradio", { name: "中文" }));
    expect(mocks.setLocale).toHaveBeenCalledWith({ data: { locale: "zh" } });
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
  });

  it("signs out to the sign-in page", async () => {
    const { user, menu } = await openMenu();
    await user.click(menu.getByRole("menuitem", { name: "Sign out" }));
    expect(mocks.signOut).toHaveBeenCalled();
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/login", search: { signedOut: true } }),
    );
  });
});
