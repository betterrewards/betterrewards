import type { Locator, Page } from "@playwright/test";

// Typed page helpers shared by the suites and the interactive store harnesses: fields are found
// by their labels and buttons by their accessible names, so markup changes do not break runs.

/** The control of a kit `Field`, found by its label (required labels end in an asterisk). */
export function field(page: Page, label: string): Locator {
  return page
    .locator(
      `xpath=(//label[normalize-space()="${label}" or normalize-space()="${label}*" or normalize-space()="${label} *"]/..//*[self::input or self::select or self::textarea])[1]`,
    )
    .first();
}

/** Submits the first form on the page (the one the flow just filled). */
export async function submitFirstForm(page: Page): Promise<void> {
  await page.locator('form button[type="submit"]').first().click();
}

/** Creates a program with the simple lifetime shape several suites seed through the UI. */
export async function createSimpleProgram(
  page: Page,
  input: {
    name: string;
    destinationUrl: string;
    percent: number;
    paysOn?: string;
    months?: number;
    holdDays: number;
  },
): Promise<void> {
  await page.goto("/admin/programs");
  await page.getByRole("button", { name: "New program" }).click();
  await field(page, "Name").fill(input.name);
  await field(page, "Landing page URL").fill(input.destinationUrl);
  await field(page, "Percent").fill(String(input.percent));
  if (input.paysOn) await field(page, "Pays on").selectOption(input.paysOn);
  if (input.months) await field(page, "Months").fill(String(input.months));
  await page.locator("summary", { hasText: "Advanced terms" }).click();
  await field(page, "Hold period (days)").fill(String(input.holdDays));
  await submitFirstForm(page);
}

/** Adds an approved partner to a program from the admin form. */
export async function addPartnerViaUI(
  page: Page,
  input: { name: string; email: string; programId: string },
): Promise<void> {
  await page.goto("/admin/partners");
  await page.getByRole("button", { name: "Add partner" }).click();
  await field(page, "Name").fill(input.name);
  await field(page, "Email").fill(input.email);
  await field(page, "Program").selectOption(input.programId);
  await submitFirstForm(page);
}
