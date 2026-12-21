import { expect, test } from "../fixtures";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";
import { seedWebBilling } from "../support/web-billing";

// Importing partners and customers: paste a CSV, check the guessed column mapping, preview,
// import, and see the good rows land while the bad one is reported. The customer flow needs a
// connected provider, seeded here with Paddle credentials in the shared config store.

test("the owner imports partners from a pasted CSV", async ({ db, ownerId, signedIn }) => {
  await seedFinishedSetup(db);
  await seedProgram(db, ownerId);
  const owner = await signedIn("owner@acme.example.com");

  await owner.goto("/admin/partners");
  await owner.getByRole("link", { name: "Import" }).click();
  await expect(owner.getByRole("heading", { name: "Import partners and customers" })).toBeVisible();
  await expect(owner.getByText(/settle anything the old tool still owes/i)).toBeVisible();

  await owner
    .getByLabel("Or paste the CSV contents")
    .fill(
      [
        "name,email,codes,external id,group,commission %",
        "Ada Example,ada@example.com,ada-creator|ada-videos,ext-100,,25",
        "Grace Example,grace@example.com,grace-creator,,,",
        "Bad Row,not-an-email,,,,",
      ].join("\n"),
    );

  // The columns are guessed from the headings.
  await expect(owner.getByLabel("Email", { exact: true })).toHaveValue("email");
  await expect(owner.getByLabel("Referral codes")).toHaveValue("codes");
  await expect(owner.getByLabel("Commission (%)")).toHaveValue("commission %");

  await owner.getByRole("button", { name: "Preview the import" }).click();
  await expect(owner.getByText("2 new partners will be created")).toBeVisible();
  await expect(owner.getByText("1 row has a problem and will be skipped")).toBeVisible();
  await expect(owner.getByText(/Enter a valid email address/).first()).toBeVisible();

  await owner.getByRole("button", { name: "Import 2 partners" }).click();
  await expect(owner.getByText("Import finished.")).toBeVisible();
  await expect(owner.getByRole("button", { name: /Download skipped rows/ })).toBeVisible();

  await owner.goto("/admin/partners");
  await expect(owner.getByRole("row", { name: /Ada Example/ })).toContainText("ada-creator");
  await expect(owner.getByRole("row", { name: /Grace Example/ })).toContainText("grace-creator");
});

test("the owner imports which partner each customer belongs to", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId);
  await seedPartner(db, {
    programId: program.id,
    ownerId,
    name: "Ada Example",
    email: "ada@example.com",
  });
  await seedWebBilling(db, ownerId, "paddle", {
    apiKey: "pdl_test_key",
    webhookSecret: "pdl_whsec_test",
  });
  const owner = await signedIn("owner@acme.example.com");

  await owner.goto("/admin/partners/import");
  await owner.getByLabel("What are you importing?").selectOption("customers");
  await expect(owner.getByLabel("Payment provider these customers use")).toHaveValue("paddle");

  await owner.getByLabel("Or paste the CSV contents").fill(
    [
      "customer id,partner email,partner code,first payment date",
      "ctm_oldcustomer,ada@example.com,,2024-03-15",
      // Ada's referral code was generated from her name when she was seeded.
      "ctm_dateless,,adaexample,",
    ].join("\n"),
  );
  await expect(owner.getByLabel("Customer id in the payment provider")).toHaveValue("customer id");

  await owner.getByRole("button", { name: "Preview the import" }).click();
  await expect(owner.getByText("2 new customer assignments will be created")).toBeVisible();
  // The dateless row is called out with what it means before anything is imported.
  await expect(owner.getByText("1 new customer has no first payment date")).toBeVisible();
  await expect(owner.getByText(/would start a fresh 12 months/)).toBeVisible();

  await owner.getByRole("button", { name: "Import 2 customers" }).click();
  await expect(owner.getByText("Import finished.")).toBeVisible();

  // Ada's customers on the partners list grew by the two imported assignments.
  await owner.goto("/admin/partners");
  await expect(owner.getByRole("row", { name: /Ada Example/ })).toContainText("2");
});
