import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PayoutMinimumsField } from "~/components/payout-minimums-field";
import { renderWithIntl } from "./render";

describe("PayoutMinimumsField", () => {
  it("shows saved minimums in major units and reports edits in minor units", async () => {
    const onChange = vi.fn<(value: Record<string, number>) => void>();
    const { user } = renderWithIntl(
      <PayoutMinimumsField value={{ usd: 2500 }} onChange={onChange} />,
    );
    const amount = screen.getByRole("textbox", { name: "Amount" });
    expect(amount).toHaveValue("25.00");

    await user.clear(amount);
    await user.type(amount, "40.5");
    expect(onChange).toHaveBeenLastCalledWith({ usd: 4050 });
  });

  it("respects each currency's decimals (JPY has none)", async () => {
    const onChange = vi.fn<(value: Record<string, number>) => void>();
    const { user } = renderWithIntl(
      <PayoutMinimumsField value={{ jpy: 3000 }} onChange={onChange} />,
    );
    const amount = screen.getByRole("textbox", { name: "Amount" });
    expect(amount).toHaveValue("3000");
    await user.clear(amount);
    await user.type(amount, "5000");
    expect(onChange).toHaveBeenLastCalledWith({ jpy: 5000 });
  });

  it("adds the next currency not yet used, and removes a row", async () => {
    const onChange = vi.fn<(value: Record<string, number>) => void>();
    const { user } = renderWithIntl(
      <PayoutMinimumsField value={{ usd: 2500 }} onChange={onChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Add currency" }));
    const currencies = screen.getAllByRole("combobox", { name: "Currency" });
    expect(currencies).toHaveLength(2);
    expect(currencies[0]).toHaveValue("usd");
    expect(currencies[1]).toHaveValue("eur");
    expect(onChange).toHaveBeenLastCalledWith({ usd: 2500, eur: 2500 });
    // A currency already in use is not offered again in the other row.
    expect(within(currencies[1]!).queryByRole("option", { name: "USD" })).not.toBeInTheDocument();
    expect(within(currencies[0]!).getByRole("option", { name: "USD" })).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    expect(onChange).toHaveBeenLastCalledWith({ eur: 2500 });
  });

  it("leaves out an amount that is not a number, and says when there is no minimum", async () => {
    const onChange = vi.fn<(value: Record<string, number>) => void>();
    const { user } = renderWithIntl(
      <PayoutMinimumsField value={{ usd: 2500 }} onChange={onChange} />,
    );
    const amount = screen.getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "abc");
    expect(onChange).toHaveBeenLastCalledWith({});

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByText("No minimum: every confirmed balance is paid.")).toBeVisible();
  });
});
