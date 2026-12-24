import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { settings } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import {
  ADMIN_ONBOARDING_STEPS,
  PARTNER_ONBOARDING_STEPS,
} from "../../apps/app/src/lib/onboarding";
import { PARTNER, seedMoneyPath } from "../support/journeys";

// Every page of the admin and the portal renders for its role on a set-up instance: no error
// page, no uncaught exception in the browser. Cheap breadth on top of the journeys.

const ADMIN_PAGES = [
  "/admin",
  "/admin/programs",
  "/admin/materials",
  "/admin/partners",
  "/admin/partners/groups",
  "/admin/partners/rules",
  "/admin/commissions",
  "/admin/conversions",
  "/admin/payouts",
  "/admin/payouts?tab=rules",
  "/admin/analytics",
  "/admin/api",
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

const PHONE = { width: 390, height: 844 };

/** The right edge of a bounding box (NaN when the element is not shown, failing comparisons). */
const rightEdge = (box: { x: number; width: number } | null) => (box ? box.x + box.width : NaN);

/**
 * The page does not scroll sideways on a 390px phone. On failure the message names the widest
 * elements that stick out (skipping content inside its own scroll container, like the nav strip).
 */
async function expectFitsPhone(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("main, [role=main], h1").first()).toBeVisible();
  const { width, offenders } = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const clipping = new Set(["auto", "scroll", "hidden", "clip"]);
    const hits: { right: number; label: string }[] = [];
    for (const element of Array.from(document.body.querySelectorAll("*"))) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.right <= viewport + 1) continue;
      let parent = element.parentElement;
      while (parent && !clipping.has(getComputedStyle(parent).overflowX))
        parent = parent.parentElement;
      if (parent) continue;
      const classes = typeof element.className === "string" ? element.className.slice(0, 60) : "";
      const text = (element.textContent ?? "").trim().slice(0, 30);
      hits.push({
        right: Math.round(box.right),
        label: `<${element.tagName.toLowerCase()} class="${classes}"> ${Math.round(box.right)}px "${text}"`,
      });
    }
    return {
      width: document.documentElement.scrollWidth,
      offenders: hits
        .toSorted((a, b) => b.right - a.right)
        .slice(0, 5)
        .map((hit) => hit.label),
    };
  });
  expect
    .soft(width, `${path} scrolls sideways on a phone:\n${offenders.join("\n")}`)
    .toBeLessThanOrEqual(PHONE.width);
}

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

test("admin pages and setup fit a 390px phone", async ({ db, ownerId, signedIn }) => {
  await seedMoneyPath(db, ownerId);
  const owner = await signedIn("owner@acme.example.com");
  await owner.setViewportSize(PHONE);
  const setup = ADMIN_ONBOARDING_STEPS.map((step) => `/admin/onboarding?step=${step}`);
  for (const path of [...ADMIN_PAGES, ...setup]) {
    await test.step(path, () => expectFitsPhone(owner, path));
  }
});

test("portal pages and partner onboarding fit a 390px phone", async ({ db, ownerId, signedIn }) => {
  await seedMoneyPath(db, ownerId);
  const partner = await signedIn(PARTNER.email);
  await partner.setViewportSize(PHONE);
  const onboarding = PARTNER_ONBOARDING_STEPS.map((step) => `/portal/onboarding?step=${step}`);
  for (const path of [...PORTAL_PAGES, ...onboarding]) {
    await test.step(path, () => expectFitsPhone(partner, path));
  }
});

test("a long company name stays inside the sidebar", async ({ db, ownerId, signedIn }) => {
  await seedMoneyPath(db, ownerId);
  const name = "The Extraordinarily Long Company Name Incorporated";
  await db.update(settings).set({ businessName: name }).where(eq(settings.id, 1));
  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin");
  // The sidebar's name wraps and steps down in size rather than running under the page.
  const shown = owner.locator(`aside a[href="/"] [title="${name}"]`);
  await expect(shown).toBeVisible();
  const nameRight = rightEdge(await shown.boundingBox());
  const sidebarRight = rightEdge(await owner.locator("aside").first().boundingBox());
  expect(nameRight).toBeLessThanOrEqual(sidebarRight - 8);
  expect(await shown.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await owner.setViewportSize(PHONE);
  await expectFitsPhone(owner, "/admin");
});
