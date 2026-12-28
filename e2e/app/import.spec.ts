import { expect, test } from "../fixtures";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";
import { seedWebBilling } from "../support/web-billing";

// Importing partners and customers: paste the files, check how their columns were matched,
// preview, import, and see the good rows land while the bad one is reported. Customers need a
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
        "name,email,codes,external_id,group,commission,favorite color",
        "Ada Example,ada@example.com,ada-creator|ada-videos,ext-100,,25,blue",
        "Grace Example,grace@example.com,grace-creator,,Core Creators,10 USD,",
        "Bad Row,not-an-email,,,,,",
      ].join("\n"),
    );

  // The columns are matched by their headings; one we do not know opens the list and says so.
  await expect(owner.getByLabel("Email", { exact: true })).toHaveValue("email");
  await expect(owner.getByLabel("Referral codes")).toHaveValue("codes");
  await expect(owner.getByLabel("Commission", { exact: true })).toHaveValue("commission");
  await expect(owner.getByText("Not imported: favorite color")).toBeVisible();

  await owner.getByRole("button", { name: "Preview the import" }).click();
  await expect(owner.getByText("2 new partners will be created")).toBeVisible();
  await expect(owner.getByText("1 row has a problem and will be skipped")).toBeVisible();
  await expect(owner.getByText(/Enter a valid email address/).first()).toBeVisible();
  // The group does not exist yet: its terms are set here, and it is created with the import.
  const group = owner.getByRole("group", { name: "Core Creators (1 new partner)" });
  await group.getByLabel("Commission", { exact: true }).selectOption("percent");
  await expect(owner.getByRole("button", { name: "Import 2 partners" })).toBeDisabled();
  await group.getByLabel("Percent", { exact: true }).fill("30");

  await owner.getByRole("button", { name: "Import 2 partners" }).click();
  await expect(owner.getByText("Import finished.")).toBeVisible();
  await expect(owner.getByRole("button", { name: /Download skipped rows/ })).toBeVisible();
  await expect(owner.getByText("To finish the switch")).toBeVisible();

  await owner.goto("/admin/partners");
  await expect(owner.getByRole("row", { name: /Ada Example/ })).toContainText("ada-creator");
  await expect(owner.getByRole("row", { name: /Grace Example/ })).toContainText("grace-creator");
  await owner.goto("/admin/partners/groups");
  await expect(owner.getByText("Core Creators").first()).toBeVisible();
});

test("the owner imports partners and their customers together", async ({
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
  await expect(owner.getByLabel("Payment provider these customers use")).toHaveValue("paddle");

  // The first box is for partners, the second for customers.
  const paste = owner.getByLabel("Or paste the CSV contents");
  await paste.first().fill("name,email,codes\nGrace Example,grace@example.com,grace-links");
  await paste.last().fill(
    [
      "customer_id,partner_email,partner_code,first_payment_date",
      "ctm_oldcustomer,ada@example.com,,2024-03-15",
      // Ada's referral code was generated from her name when she was seeded.
      "ctm_dateless,,adaexample,",
      // Grace is created by this same import.
      "ctm_grace,,grace-links,2025-02-01",
    ].join("\n"),
  );

  await owner.getByRole("button", { name: "Preview the import" }).click();
  await expect(owner.getByText("1 new partner will be created")).toBeVisible();
  await expect(owner.getByText("3 new customer assignments will be created")).toBeVisible();
  // The dateless row is called out with what it means before anything is imported.
  await expect(owner.getByText("1 new customer has no first payment date")).toBeVisible();
  await expect(owner.getByText(/would start a fresh 12 months/)).toBeVisible();

  await owner.getByRole("button", { name: "Import 1 partner and 3 customers" }).click();
  await expect(owner.getByText("Import finished.")).toBeVisible();

  // Ada's customers on the partners list grew by the two imported assignments.
  await owner.goto("/admin/partners");
  await expect(owner.getByRole("row", { name: /Ada Example/ })).toContainText("2");
  await expect(owner.getByRole("row", { name: /Grace Example/ })).toContainText("grace-links");
});

test("the owner chooses a platform to import from instead of files", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  await seedProgram(db, ownerId);
  const owner = await signedIn("owner@acme.example.com");

  // What the platform answers is covered without a browser (import-sources.test.ts): no key is
  // sent from here.
  await owner.goto("/admin/partners/import");
  await owner.getByLabel("Import from").selectOption("Affonso");
  await expect(owner.getByLabel("Or paste the CSV contents")).toHaveCount(0);
  await expect(owner.getByText(/read:affiliates, read:referrals, read:program/)).toBeVisible();
  const preview = owner.getByRole("button", { name: "Preview the import" });
  await expect(preview).toBeDisabled();
  await owner.getByLabel("Affonso API key").fill("sk_live_example");
  await expect(preview).toBeEnabled();

  // A platform whose keys cannot be limited says so instead of naming permissions.
  for (const name of ["Rewardful", "Tolt"]) {
    await owner.getByLabel("Import from").selectOption(name);
    await expect(owner.getByLabel(`${name} API key`)).toHaveValue("");
    await expect(owner.getByText(`${name} keys give full access`)).toBeVisible();
  }
  await owner.getByLabel("Import from").selectOption("Affonso");
  await owner.getByLabel("Affonso API key").fill("sk_live_example");

  // Going back to files forgets the key.
  await owner.getByLabel("Import from").selectOption("CSV files");
  await owner.getByLabel("Import from").selectOption("Affonso");
  await expect(owner.getByLabel("Affonso API key")).toHaveValue("");
});
