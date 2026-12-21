import { expect, test } from "../fixtures";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";

// Partner groups: create a group with its own terms, move a partner into it from the list,
// see the terms in force (and their source) on the partner, then delete the group behind a
// confirmation that says what happens to its members. Each test starts from a fresh instance.

test("the owner manages groups and moves a partner into one", async ({ db, ownerId, signedIn }) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, {
    rate: { type: "percent", bps: 2500 },
    duration: { kind: "lifetime" },
    holdDays: 0,
  });
  await seedPartner(db, {
    programId: program.id,
    ownerId,
    name: "Ada Example",
    email: "ada@example.com",
  });
  const owner = await signedIn("owner@acme.example.com");

  await owner.goto("/admin/partners/groups");
  await expect(owner.getByRole("heading", { name: "Partner groups" })).toBeVisible();
  await expect(
    owner.getByText(
      "No groups yet. Create one to change a whole batch of partners' commission at once.",
    ),
  ).toBeVisible();

  // Create a group at 30% with a 7-day hold; the form says this only affects future payments.
  await owner.getByRole("button", { name: "New group" }).click();
  await owner.getByLabel("Group name").fill("City Crew");
  await owner.getByLabel("Commission", { exact: true }).selectOption("percent");
  await owner.getByLabel("Percent").fill("30");
  await owner.getByLabel("Hold period (days)").fill("7");
  await expect(
    owner.getByText(
      "Changes apply to future payments only. Commissions already recorded do not change.",
    ),
  ).toBeVisible();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "City Crew" })).toBeVisible();
  await expect(owner.getByText("0 partners in this group")).toBeVisible();
  await expect(owner.getByText("30%", { exact: true })).toBeVisible();
  // Saving an edit closes its form.
  await owner.getByRole("button", { name: "Edit group" }).click();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByLabel("Group name")).toHaveCount(0);

  // Move Ada into the group from the partners list.
  await owner.goto("/admin/partners");
  await owner.getByLabel(/Select Ada Example/).check();
  await expect(owner.getByText("1 partner selected")).toBeVisible();
  await owner.getByLabel("Move to group").selectOption({ label: "City Crew" });
  await owner.getByRole("button", { name: "Move to group", exact: true }).click();
  await expect(owner.getByText("1 partner selected")).toHaveCount(0);
  await expect(owner.getByRole("row", { name: /Ada Example/ })).toContainText("City Crew");

  // Her detail page shows the group and where each term in force comes from.
  await owner.getByRole("link", { name: "Ada Example" }).click();
  await expect(owner.getByText("Terms in force", { exact: true })).toBeVisible();
  await expect(owner.getByText("30%", { exact: true })).toBeVisible();
  await expect(owner.locator("dd", { hasText: /^7$/ })).toBeVisible();
  // The rate and the hold period come from the group, the duration from the program.
  await expect(owner.getByRole("link", { name: "City Crew" })).toHaveCount(2);

  // Removing her from the group puts the program's 25% back in force.
  await owner.getByLabel("Group", { exact: true }).selectOption({ label: "No group" });
  await expect(owner.getByText("25%", { exact: true })).toBeVisible();
  await expect(owner.getByText("from the program").first()).toBeVisible();

  // Deleting a group asks first and says its members fall back to the program's terms.
  await owner.goto("/admin/partners/groups");
  await owner.getByRole("button", { name: "Delete group", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Delete City Crew?" })).toBeVisible();
  await expect(owner.getByText(/only future payments are affected/)).toBeVisible();
  await owner.getByRole("button", { name: "Delete this group" }).click();
  await expect(owner.getByRole("heading", { name: "City Crew" })).toHaveCount(0);
  await expect(
    owner.getByText(
      "No groups yet. Create one to change a whole batch of partners' commission at once.",
    ),
  ).toBeVisible();
});
