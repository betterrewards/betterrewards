import { settings, users } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import type { Database } from "../support/db";
import { seedFinishedSetup, seedProgram } from "../support/seed";

// The owner's settings live on the pages they are about, each with its own form: saving one
// leaves the others as they are.

const OWNER = "owner@acme.example.com";

const stored = async (db: Database) => (await db.select().from(settings))[0];

test("the owner sets the brand, the application rules and the payout rules", async ({
  db,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const owner = await signedIn(OWNER);

  // From Settings to where partners are let in.
  await owner.goto("/admin/settings");
  await owner.getByRole("link", { name: "Application rules" }).click();
  await expect(owner.getByRole("heading", { name: "Application rules" })).toBeVisible();
  await owner.getByRole("radio", { name: /I review each application, with proof/ }).check();
  await owner.getByLabel("Partner agreement").fill("No ads on our brand name.");
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  const rules = {
    autoApprovePartners: false,
    requirePartnerProof: true,
    partnerTerms: "No ads on our brand name.",
  };
  await expect.poll(() => stored(db)).toMatchObject(rules);

  await owner.goto("/admin/settings");
  await owner.getByRole("link", { name: "Payout rules" }).click();
  await expect(owner).toHaveURL(/\/admin\/payouts\?tab=rules/);
  await owner.getByLabel("Payout day").selectOption("15");
  await owner.getByRole("button", { name: "Add currency" }).click();
  await owner.getByLabel("Amount").first().fill("50");
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await stored(db))?.payoutDay).toBe(15);
  const payouts = { payoutDay: 15, payoutMinimums: (await stored(db))?.payoutMinimums };
  expect(Object.values(payouts.payoutMinimums ?? {})).toContain(5000);

  await owner.goto("/admin/settings");
  await owner.getByLabel("Product name").fill("Acme Two");
  await owner.getByRole("button", { name: "Save settings" }).click();
  await expect
    .poll(() => stored(db))
    .toMatchObject({
      businessName: "Acme Two",
      ...rules,
      ...payouts,
    });

  // The choice is there again, and approving automatically asks for no proof any more.
  await owner.goto("/admin/partners/rules");
  await expect(owner.getByRole("radio", { name: /with proof/ })).toBeChecked();
  await owner.getByRole("radio", { name: /Approve them automatically/ }).check();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => stored(db))
    .toMatchObject({ ...rules, autoApprovePartners: true, requirePartnerProof: false });
});

test("an admin sees the rules and cannot change them", async ({ db, signedIn }) => {
  await seedFinishedSetup(db);
  await db
    .insert(users)
    .values({ id: "usr_admin", email: "admin@acme.example.com", role: "admin" });
  const admin = await signedIn("admin@acme.example.com");
  await admin.goto("/admin/partners/rules");
  await expect(admin.getByText("Only the owner can change settings.")).toBeVisible();
  await expect(admin.getByRole("radio").first()).toBeDisabled();
  await expect(admin.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await admin.goto("/admin/payouts?tab=rules");
  await expect(admin.getByLabel("Payout day")).toBeDisabled();
});

test("the owner builds the product page, and applicants see it", async ({
  db,
  ownerId,
  page,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId);
  const owner = await signedIn(OWNER);
  await owner.goto("/admin");
  // Any picture will do: this page's own.
  const picture = await owner.screenshot();
  const reminder = owner.getByText("Your product page has no screenshots or tagline yet");
  await expect(reminder).toBeVisible();
  await owner.getByRole("link", { name: "Complete it" }).click();

  await owner.getByLabel("Add images").setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: picture },
    { name: "two.png", mimeType: "image/png", buffer: picture },
  ]);
  const captions = owner.getByLabel(/^Caption of image/);
  await expect(captions).toHaveCount(2);
  await captions.nth(1).fill("The dashboard");
  await captions.nth(1).blur();
  await owner.getByRole("button", { name: "Move image 2 earlier" }).click();
  await expect(captions.first()).toHaveValue("The dashboard");
  await owner.getByRole("button", { name: "Remove image 2" }).click();
  await expect(captions).toHaveCount(1);

  await owner.getByLabel("Tagline").fill("Reports that write themselves");
  const about = owner.getByLabel("About your product");
  await about.fill("Turns your numbers into a weekly report.\n\nWhat you get");
  await owner.getByRole("button", { name: "Heading" }).click();
  await expect(about).toHaveValue(/## What you get$/);
  await about.press("End");
  await about.pressSequentially("\n");
  await owner.getByRole("button", { name: "List" }).click();
  await about.pressSequentially("One page a week");
  await owner.getByLabel("Who it is for").fill("Founders, Analysts, founders");
  await owner.getByRole("button", { name: "Save settings" }).click();
  await expect
    .poll(() => stored(db))
    .toMatchObject({
      tagline: "Reports that write themselves",
      about: "Turns your numbers into a weekly report.\n\n## What you get\n- One page a week",
      audiences: ["Founders", "Analysts"],
    });

  await owner.getByRole("link", { name: "Overview" }).click();
  await expect(owner.getByRole("link", { name: "New program" })).toBeVisible();
  await expect(owner.getByText(/^Your product page has no/)).toHaveCount(0);

  await page.goto(`/join/${program.slug}`);
  await expect(page.getByText("Reports that write themselves")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What you get" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "One page a week" })).toBeVisible();
  const shown = page.getByRole("img", { name: "The dashboard" });
  await expect
    .poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(600);
});
