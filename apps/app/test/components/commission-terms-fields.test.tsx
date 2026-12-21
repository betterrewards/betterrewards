import type { CommissionRule, PartnerOverride } from "@betterrewards/core";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommissionTermsFields, type TermsDraft } from "~/components/commission-terms-fields";
import { renderWithIntl } from "./render";

const inherited: CommissionRule = {
  rate: { type: "percent", bps: 2000 },
  duration: { kind: "first_payment" },
  holdDays: 30,
};

const renderFields = (
  initial: PartnerOverride | null,
  inheritedRule: CommissionRule = inherited,
) => {
  const onDraft = vi.fn<(draft: TermsDraft | null) => void>();
  const rendered = renderWithIntl(
    <CommissionTermsFields initial={initial} inherited={inheritedRule} onDraft={onDraft} />,
  );
  return { onDraft, ...rendered };
};

describe("CommissionTermsFields", () => {
  it("shows what an empty field inherits, and drafts all-null", () => {
    const { onDraft } = renderFields(null);
    expect(screen.getByText("Inherits 20%")).toBeVisible();
    expect(screen.getByText("Inherits First payment only")).toBeVisible();
    expect(screen.getByLabelText("Hold period (days)")).toHaveAttribute("placeholder", "30");
    expect(onDraft).toHaveBeenLastCalledWith({ rate: null, duration: null, holdDays: null });
  });

  it("a flat JPY amount parses in yen and survives rendering back", async () => {
    const { onDraft, user } = renderFields({
      rate: { type: "flat", amount: 1500, currency: "jpy" },
    });
    const amount = screen.getByRole("textbox", { name: "Amount" });
    expect(amount).toHaveValue("1500");
    expect(screen.getByLabelText("Currency")).toHaveValue("jpy");
    expect(onDraft).toHaveBeenLastCalledWith({
      rate: { type: "flat", amount: 1500, currency: "jpy" },
      duration: null,
      holdDays: null,
    });

    await user.clear(amount);
    await user.type(amount, "2000");
    expect(onDraft).toHaveBeenLastCalledWith({
      rate: { type: "flat", amount: 2000, currency: "jpy" },
      duration: null,
      holdDays: null,
    });

    // A fractional yen amount is not a whole yen: the draft is refused, not rounded to zero.
    await user.clear(amount);
    await user.type(amount, "10.5");
    expect(onDraft).toHaveBeenLastCalledWith(null);
    expect(screen.getByText("Enter an amount in JPY.")).toBeVisible();
  });

  it("0% is a real percent, and a blank percent is refused", async () => {
    const { onDraft, user } = renderFields(null);
    await user.selectOptions(screen.getByLabelText("Commission"), "percent");
    const percent = screen.getByLabelText("Percent");
    expect(percent).toHaveAttribute("placeholder", "20");
    expect(screen.getByText("Enter a percent between 0 and 100.")).toBeVisible();
    expect(onDraft).toHaveBeenLastCalledWith(null);

    await user.type(percent, "0");
    expect(onDraft).toHaveBeenLastCalledWith({
      rate: { type: "percent", bps: 0 },
      duration: null,
      holdDays: null,
    });
  });

  it("a saved 0% renders back as 0, not as empty", () => {
    renderFields({ rate: { type: "percent", bps: 0 }, holdDays: 0 });
    expect(screen.getByLabelText("Percent")).toHaveValue(0);
    expect(screen.getByLabelText("Hold period (days)")).toHaveValue(0);
  });

  it("months and hold days draft as numbers, hold days empty inherits", async () => {
    const { onDraft, user } = renderFields(null);
    await user.selectOptions(screen.getByLabelText("Pays on"), "fixed_months");
    const months = screen.getByLabelText("Months");
    expect(months).toHaveAttribute("placeholder", "12");
    await user.clear(months);
    await user.type(months, "6");
    await user.type(screen.getByLabelText("Hold period (days)"), "14");
    expect(onDraft).toHaveBeenLastCalledWith({
      rate: null,
      duration: { kind: "fixed_months", months: 6 },
      holdDays: 14,
    });
  });
});
