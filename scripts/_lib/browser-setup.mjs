/**
 * Browser setup shared by the live scripts: sign-in (mailpit magic link), the kit
 * label-adjacent field locator, and the admin program/partner forms. Centralizing these
 * keeps id-based selectors out of the scripts — fields are found by their labels and
 * buttons by their accessible names, so markup id renames do not break the runs.
 * The one scoped CSS left is submitFirstForm: several forms can be mounted at once and
 * only the first form's submit is meant, which roles cannot disambiguate.
 */

/** The input of a kit `Field`: the first control next to the label with this exact text. */
export const field = (page, label) =>
  page
    .locator(
      // Required fields render a trailing asterisk inside the label; accept both forms.
      `xpath=(//label[normalize-space()="${label}" or normalize-space()="${label}*" or normalize-space()="${label} *"]/..//*[self::input or self::select or self::textarea])[1]`,
    )
    .first();

/** Clicks the first form's submit button (the form the flow just filled). */
export async function submitFirstForm(page) {
  await page.locator('form button[type="submit"]').first().click();
}

/**
 * Signs in with a magic link: requests it, waits for the mail, follows the link.
 * `mailTo(to, after, subject)` returns the mail text (or an object with a Text field).
 */
export async function signIn(page, appUrl, email, mailTo, check) {
  const started = new Date();
  await page.goto(`${appUrl}/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await page.getByText(/Check your inbox/).waitFor();
  const mail = await mailTo(email, started, /sign[- ]in/i);
  const text = typeof mail === "string" ? mail : (mail?.Text ?? "");
  await page.goto(text.match(/https?:\/\/\S+/)?.[0] ?? "");
  await page.waitForLoadState("networkidle");
  check(true, `${email} signed in`);
}

/** Opens the new-program form and expands Advanced terms. */
export async function openProgramForm(page, appUrl) {
  await page.goto(`${appUrl}/admin/programs`);
  await page.getByRole("button", { name: "New program" }).click();
  await page.locator("summary", { hasText: "Advanced terms" }).click();
}

/**
 * Creates a program with the simple lifetime shape several suites seed: name, landing
 * page, percent rate, optional pays-on/months, hold days; then submits the form.
 * Suites needing more (discounts, product picks) compose from `field` instead.
 */
export async function createSimpleProgram(
  page,
  { appUrl, name, destinationUrl, percent, paysOn, months, holdDays },
) {
  await page.goto(`${appUrl}/admin/programs`);
  await page.getByRole("button", { name: "New program" }).click();
  await field(page, "Name").fill(name);
  await field(page, "Landing page URL").fill(destinationUrl);
  await field(page, "Percent").fill(String(percent));
  if (paysOn) await field(page, "Pays on").selectOption(paysOn);
  if (months) await field(page, "Months").fill(String(months));
  await page.locator("summary", { hasText: "Advanced terms" }).click();
  await field(page, "Hold period (days)").fill(String(holdDays));
  await submitFirstForm(page);
}

/** Adds an approved partner to a program from the admin form, then submits. */
export async function addPartnerViaUI(page, { appUrl, name, email, programId }) {
  await page.goto(`${appUrl}/admin/partners`);
  await page.getByRole("button", { name: "Add partner" }).click();
  await field(page, "Name").fill(name);
  await field(page, "Email").fill(email);
  await field(page, "Program").selectOption(programId);
  await submitFirstForm(page);
}
