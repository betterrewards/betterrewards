import { expect, test } from "../fixtures";
import { seedFinishedSetup } from "../support/seed";

// The Notifications & webhooks page: add a signed webhook destination for a sale event, add a
// Slack destination (its URL is a secret: only the masked form is ever shown), and delete it
// again behind a confirmation. Each test starts from a fresh instance.

test("the owner adds destinations, sees chat URLs only masked, and can delete one", async ({
  db,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/webhooks");

  await expect(owner.getByRole("heading", { name: "Notifications & webhooks" })).toBeVisible();
  await expect(
    owner.getByText("No destinations yet. Add one above to start receiving notifications."),
  ).toBeVisible();
  await expect(owner.getByLabel(/commission\.created/)).toBeVisible();
  await expect(owner.getByText("A commission was recorded for a sale.")).toBeVisible();

  // A webhook destination subscribed to sale events only.
  await owner.getByLabel("URL").fill("https://hooks.example.com/rewards");
  await owner.getByLabel(/commission\.created/).check();
  await owner.getByRole("button", { name: "Create", exact: true }).click();
  await expect(owner.getByText("https://hooks.example.com/rewards")).toBeVisible();
  await expect(owner.getByText("commission.created", { exact: true })).toBeVisible();

  // A Slack destination: the secret part of its URL never appears on the page.
  await owner.getByLabel("Type").selectOption("slack");
  await owner
    .getByLabel("URL")
    .fill("https://hooks.slack.com/services/T00000000/B00000000/secretsegmentvalue");
  await owner.getByRole("button", { name: "Create", exact: true }).click();
  await expect(owner.getByText("https://hooks.slack.com/services/•••")).toBeVisible();
  await expect(owner.locator("p", { hasText: "All events a channel can receive" })).toBeVisible();
  await expect(owner.getByText(/secretsegmentvalue/)).toHaveCount(0);
  await expect(
    owner.getByText("Nothing sent yet. Use Send test on a destination to try it."),
  ).toBeVisible();

  // Deleting asks first, and the masked card (added last) goes away.
  await owner.getByRole("button", { name: "Delete", exact: true }).last().click();
  await expect(owner.getByRole("heading", { name: "Delete this destination?" })).toBeVisible();
  await owner.getByRole("button", { name: "Delete destination" }).click();
  await expect(owner.getByText("https://hooks.slack.com/services/•••")).toHaveCount(0);
  await expect(owner.getByText("https://hooks.example.com/rewards")).toBeVisible();
});
