import type { Page } from "playwright-core";
import type { Mailbox } from "./mail";
import { pollUntil, sleep } from "./wait";

// For the interactive store harnesses (scripts/e2e-app-store, scripts/e2e-google-play): a human
// buys on a device while the script follows the store, so they run as scripts (tsx), not
// Playwright tests. Same typed reads (support/db.ts) and mailbox as the suites.

export { pollUntil as waitFor, sleep };

/** Fails the run with a message, or logs it as passed. */
export function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.info(`  ok: ${message}`);
}

export const step = (name: string) => console.info(`\n== ${name}`);

/** Signs in with a magic link from the mailbox. */
export async function signIn(page: Page, mail: Mailbox, email: string): Promise<void> {
  const requested = new Date();
  await page.goto("/login");
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await page.getByText(/Check your inbox/).waitFor();
  const message = await mail.waitFor(email, requested, /sign[- ]in/i);
  const link = message.Text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error(`no sign-in link in the mail to ${email}`);
  await page.goto(link);
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}
