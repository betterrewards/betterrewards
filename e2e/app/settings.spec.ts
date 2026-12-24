import { settings, users } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import type { Database } from "../support/db";
import { seedFinishedSetup } from "../support/seed";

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
