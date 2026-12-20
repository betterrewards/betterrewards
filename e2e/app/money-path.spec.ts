import { expect, test } from "../fixtures";
import {
  entryCountForPartner,
  ledgerTextForClick,
  payoutStatusForBatch,
  latestPayoutBatchId,
} from "../support/db";
import {
  clickThrough,
  PARTNER,
  reportPurchase,
  seedMoneyPath,
  seedPayoutMethod,
} from "../support/journeys";
import { eventually } from "../support/poll";

// The money path with no external account: a partner's link is clicked, RevenueCat reports a
// purchase that carries the click, the partner sees the commission, and the owner approves and
// pays it. Each test starts from a fresh instance (`fresh`).

test("a purchase through a partner's link earns a commission the partner and owner see", async ({
  db,
  ownerId,
  page,
  request,
  signedIn,
}) => {
  const { partnerId, code } = await seedMoneyPath(db, ownerId);
  const clickId = await clickThrough(page, db, partnerId, code);

  const response = await reportPurchase(request, {
    clickId,
    transactionId: "txn_e2e_1",
    price: 200,
  });
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ outcome: { result: "earned", amount: 5000 } });
  expect(await ledgerTextForClick(db, clickId)).toEqual(["earning 5000 pending"]);

  const partner = await signedIn(PARTNER.email);
  await partner.goto("/portal/commissions");
  await expect(partner.getByText("$50.00").first()).toBeVisible();

  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/commissions");
  await expect(owner.getByRole("row", { name: /Pat Partner/ }).first()).toContainText("$50.00");
});

test("a webhook without the shared secret is refused and records nothing", async ({
  db,
  ownerId,
  page,
  request,
}) => {
  const { partnerId, code } = await seedMoneyPath(db, ownerId);
  const clickId = await clickThrough(page, db, partnerId, code);

  const forged = await request.post("/api/webhooks/billing/revenuecat", {
    headers: { authorization: "Bearer not-the-secret" },
    data: { api_version: "1.0", event: { id: "evt_forged", type: "INITIAL_PURCHASE" } },
  });
  expect(forged.status()).toBe(401);
  expect(await entryCountForPartner(db, partnerId)).toBe(0);
  expect(await ledgerTextForClick(db, clickId)).toEqual([]);
});

test("the owner approves a commission, pays it in a batch, and the partner is told", async ({
  db,
  ownerId,
  mail,
  page,
  request,
  signedIn,
}) => {
  const { partnerId, code } = await seedMoneyPath(db, ownerId);
  const clickId = await clickThrough(page, db, partnerId, code);
  expect(
    (await reportPurchase(request, { clickId, transactionId: "txn_e2e_2", price: 200 })).ok(),
  ).toBe(true);
  await seedPayoutMethod(db, PARTNER.email);
  const started = new Date();

  const owner = await signedIn("owner@acme.example.com");
  await test.step("approve the commission before its hold ends", async () => {
    await owner.goto("/admin/commissions");
    await owner.getByRole("button", { name: "Approve now" }).click();
    await owner
      .getByRole("dialog")
      .getByRole("button", { name: "Approve this commission now" })
      .click();
    await expect.poll(() => ledgerTextForClick(db, clickId)).toEqual(["earning 5000 approved"]);
  });

  await test.step("create a payout batch and mark the payout paid", async () => {
    await owner.goto("/admin/payouts");
    await owner.getByRole("button", { name: "Create payout batch (1)" }).click();
    await owner.getByRole("button", { name: "Mark paid" }).first().click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Payment reference" }).fill("PP-E2E-123");
    await dialog.getByRole("textbox", { name: "Payment reference" }).press("Enter");
    const batchId = await eventually("the payout batch", () => latestPayoutBatchId(db));
    await expect.poll(() => payoutStatusForBatch(db, batchId)).toEqual(["paid"]);
  });

  await test.step("the partner gets the email and sees the payout", async () => {
    const message = await mail.waitFor(PARTNER.email, started, /^Payout sent: \$50\.00$/);
    expect(message.Text).toContain("PP-E2E-123");
    const partner = await signedIn(PARTNER.email);
    await partner.goto("/portal/payouts");
    await expect(partner.getByText("$50.00").first()).toBeVisible();
    await expect(partner.getByText("PP-E2E-123").first()).toBeVisible();
  });
});
