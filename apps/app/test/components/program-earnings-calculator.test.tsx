import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProgramEarningsCalculator, type PublicProgramItem } from "~/components/public-program";
import { renderWithIntl } from "./render";

const baseProgram = (overrides: Partial<PublicProgramItem> = {}): PublicProgramItem => ({
  id: "prog_1",
  slug: "partner-program",
  name: "Podwise Partner Program",
  description: null,
  destinationUrl: "https://podwise.ai",
  rateType: "percent",
  rateBps: 2000,
  rateAmount: null,
  rateCurrency: null,
  durationKind: "fixed_months",
  durationMonths: 12,
  holdDays: 60,
  attributionWindowDays: 90,
  attributionModel: "last_click",
  discountBps: 2000,
  defaultEstimatePrice: { amountMajor: 20, currency: "usd" },
  ...overrides,
});

describe("ProgramEarningsCalculator", () => {
  it("leads with the multi-month total and shows the monthly breakdown below", () => {
    renderWithIntl(<ProgramEarningsCalculator programs={[baseProgram()]} compact />);

    expect(screen.getByLabelText("Avg. monthly payment (USD)")).toHaveValue(20);
    expect(screen.getByText("$2,400.00")).toBeInTheDocument();
    expect(screen.getByText("over 12 months")).toBeInTheDocument();
    expect(screen.getByText("$200.00 per month with recurring payments")).toBeInTheDocument();
  });

  it("caps lifetime programs to the first 12 months with clear wording", () => {
    renderWithIntl(
      <ProgramEarningsCalculator
        programs={[baseProgram({ durationKind: "lifetime", durationMonths: null })]}
        compact
      />,
    );

    expect(screen.getByText("$2,400.00")).toBeInTheDocument();
    expect(screen.getByText("over the first 12 months")).toBeInTheDocument();
    expect(screen.getByText("$200.00 per month with recurring payments")).toBeInTheDocument();
  });

  it("keeps first-payment programs on a single-payment total without a monthly breakdown", () => {
    renderWithIntl(
      <ProgramEarningsCalculator
        programs={[baseProgram({ durationKind: "first_payment", durationMonths: null })]}
        compact
      />,
    );

    expect(screen.getByLabelText("Avg. payment (USD)")).toHaveValue(20);
    expect(screen.getByText("$200.00")).toBeInTheDocument();
    expect(screen.getByText("estimated")).toBeInTheDocument();
    expect(screen.queryByText(/per month with recurring payments/)).not.toBeInTheDocument();
  });
});
