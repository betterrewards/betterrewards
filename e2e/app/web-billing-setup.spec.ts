import { expect, test } from "../fixtures";
import { env } from "../support/env";
import { seedFinishedSetup, seedProgram } from "../support/seed";
import { seedWebBilling, seedWebProduct } from "../support/web-billing";

// An owner who sells on the web through Paddle only (no Stripe): the overview, the tracking page
// and the setup wizard's program step must treat Paddle as their web checkout, the way they treat
// Stripe for a Stripe owner.

const API_KEY = "pdl_sdbx_apikey_e2e_fixture_000000";
const WEBHOOK_SECRET = "pdl_ntfset_e2e_webhook_secret_0123456789";

test("a Paddle-only owner is asked for the snippet and shown how Paddle takes the click", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  await seedProgram(db, ownerId);
  await seedWebBilling(db, ownerId, "paddle", {
    apiKey: API_KEY,
    webhookSecret: WEBHOOK_SECRET,
    keyValid: true,
  });
  const owner = await signedIn(env.ownerEmail);

  await test.step("the overview lists the web tracking steps still missing", async () => {
    await owner.goto("/admin");
    const alert = owner.getByRole("alert").filter({ hasText: "Billing connected (Paddle)" });
    await expect(alert).toBeVisible();
    await expect(alert.getByText("Tracking snippet installed")).toBeVisible();
    await expect(
      alert.getByText("Checkout passes the click to your payment provider"),
    ).toBeVisible();
  });

  await test.step("the tracking page explains Paddle's checkout, not Stripe's", async () => {
    await owner.goto("/admin/install");
    await expect(owner.getByText("2. Pass the click to your checkout")).toBeVisible();
    await expect(owner.getByText("Stripe Payment Links / Pricing Table")).toHaveCount(0);
    await owner.getByRole("tab", { name: "Paddle.js buttons" }).click();
    await expect(owner.getByText(/data-custom-data when they are clicked/)).toBeVisible();
    await owner.getByRole("tab", { name: "Paddle.Checkout.open" }).click();
    await expect(
      owner.getByText(/customData: \{ betterrewards_referral: referral \}/),
    ).toBeVisible();
  });
});

test("the wizard's program step offers Paddle's products and its codes", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  await seedWebBilling(db, ownerId, "paddle", {
    apiKey: API_KEY,
    webhookSecret: WEBHOOK_SECRET,
    keyValid: true,
  });
  await seedWebProduct(db, "paddle", {
    id: "pro_e2e_paddle_pro",
    name: "Paddle Pro",
    priceId: "pri_e2e_paddle_pro",
    unitAmount: 1000,
  });
  const owner = await signedIn(env.ownerEmail);
  await owner.goto("/admin/onboarding?step=program");

  const products = owner.getByRole("group", { name: "Products" });
  await expect(products.getByText("Paddle", { exact: true })).toBeVisible();
  await expect(products.locator("option", { hasText: "Paddle Pro" })).toHaveCount(1);
  // Paddle creates the codes: no warning that nothing can give the discount.
  await expect(owner.getByText("Customer discount")).toBeVisible();
  await expect(owner.getByText(/Nothing connected can give this discount yet/)).toHaveCount(0);
});
