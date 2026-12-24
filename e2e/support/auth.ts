import { expect, type Page } from "@playwright/test";
import type { Mailbox } from "./mail";

/** Requests a magic link, follows it from the mail and waits to leave the login page. */
export async function signInWithMagicLink(
  page: Page,
  mail: Mailbox,
  email: string,
  /** Where the link leads, when not simply past the login page. */
  options: { lands?: RegExp } = {},
): Promise<void> {
  const requested = new Date();
  await page.goto("/login");
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByText(/Check your inbox/)).toBeVisible();
  const message = await mail.waitFor(email, requested, /sign[- ]in/i);
  const link = message.Text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error(`no sign-in link in the mail to ${email}`);
  await page.goto(link);
  await (options.lands
    ? expect(page).toHaveURL(options.lands)
    : expect(page).not.toHaveURL(/\/login/));
}
