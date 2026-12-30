import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { PreferencesCard } from "~/components/preferences-card";
import { renderWithIntl } from "./render";

const mocks = vi.hoisted(() => ({
  setLocale: vi.fn<(input: { data: { locale: string } }) => Promise<void>>(async () => undefined),
  invalidate: vi.fn<() => void>(),
}));
vi.mock("~/i18n/locale", () => ({ setLocale: mocks.setLocale }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: mocks.invalidate }),
}));

beforeEach(() => vi.clearAllMocks());

describe.each([
  ["the settings page", PreferencesCard],
  ["pages without settings", LocaleSwitcher],
])("the language on %s", (_, Picker) => {
  it("lists every language in its own words and saves the choice", async () => {
    const { user } = renderWithIntl(<Picker />);
    const select = screen.getByLabelText("Language");
    expect(select).toHaveDisplayValue("English");

    await user.selectOptions(select, "中文");
    expect(mocks.setLocale).toHaveBeenCalledWith({ data: { locale: "zh" } });
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
  });
});
