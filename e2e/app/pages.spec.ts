import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { PARTNER, seedMoneyPath } from "../support/journeys";

// Every page of the admin and the portal renders for its role on a set-up instance: no error
// page, no uncaught exception in the browser. Cheap breadth on top of the journeys.

const ADMIN_PAGES = [
  "/admin",
  "/admin/programs",
  "/admin/partners",
  "/admin/commissions",
  "/admin/conversions",
  "/admin/payouts",
  "/admin/analytics",
  "/admin/network",
  "/admin/integrations",
  "/admin/install",
  "/admin/stripe",
  "/admin/paddle",
  "/admin/polar",
  "/admin/creem",
  "/admin/dodo",
  "/admin/app-store",
  "/admin/google-play",
  "/admin/revenuecat",
  "/admin/webhooks",
  "/admin/audit",
  "/admin/settings",
];

const PORTAL_PAGES = [
  "/portal",
  "/portal/programs",
  "/portal/links",
  "/portal/commissions",
  "/portal/payouts",
  "/portal/analytics",
  "/portal/account",
];

async function expectRenders(page: Page, path: string) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(path);
  await expect(page.locator("main, [role=main], h1").first()).toBeVisible();
  // The error and not-found pages' titles (exact: page copy may say "nothing here").
  await expect(page.getByText("That didn't work.", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Nothing here.", { exact: true })).toHaveCount(0);
  expect(errors, `uncaught errors on ${path}`).toEqual([]);
}

test("every admin page renders for the owner", async ({ db, ownerId, signedIn }) => {
  await seedMoneyPath(db, ownerId);
  const owner = await signedIn("owner@acme.example.com");
  for (const path of ADMIN_PAGES) {
    await test.step(path, () => expectRenders(owner, path));
  }
});

test("every portal page renders for a partner", async ({ db, ownerId, signedIn }) => {
  await seedMoneyPath(db, ownerId);
  const partner = await signedIn(PARTNER.email);
  for (const path of PORTAL_PAGES) {
    await test.step(path, () => expectRenders(partner, path));
  }
});
