import { eq } from "drizzle-orm";
import {
  commissionEntries,
  partners,
  referrals,
  riskFlags,
} from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";

// Risk hints: a shared-payout hint and a one-time-email hint are seeded for two partners.
// The owner sees them on the risk page, dismisses one with a note (it stays under "All hints"
// with the note), sees the other on the partner page and flagged on the payouts page, then
// suspends that partner from the risk page, which confirms the hint.
test("risk hints show on three pages, dismiss with a note, and suspend a partner", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, {
    rate: { type: "percent", bps: 2500 },
    duration: { kind: "lifetime" },
    holdDays: 0,
  });
  const adaId = await seedPartner(db, {
    programId: program.id,
    ownerId,
    name: "Ada Example",
    email: "ada@example.com",
  });
  const benId = await seedPartner(db, {
    programId: program.id,
    ownerId,
    name: "Ben Example",
    email: "ben@example.com",
  });
  const [ben] = await db
    .select({ userId: partners.userId })
    .from(partners)
    .where(eq(partners.id, benId));
  if (!ben?.userId) throw new Error("Ben has no account in the seed");
  const now = new Date();
  await db.insert(riskFlags).values([
    {
      id: "rsk_e2e_shared",
      partnerId: adaId,
      kind: "shared_payout",
      subject: ben.userId ?? "usr_e2e_ben",
      status: "open",
      evidence: { partnerIds: [benId] },
      firstSeenAt: now,
      lastSeenAt: now,
    },
    {
      id: "rsk_e2e_disposable",
      partnerId: benId,
      kind: "disposable_email",
      subject: "mailinator.com",
      status: "open",
      evidence: { domain: "mailinator.com", matchedDomain: "mailinator.com" },
      firstSeenAt: now,
      lastSeenAt: now,
    },
  ]);

  // Ben is payable (an approved commission and his own external id), so the payouts page
  // labels his row with a link to the risk page.
  await db.update(partners).set({ externalId: "ext-ben-risk" }).where(eq(partners.id, benId));
  await db.insert(referrals).values({
    id: "ref_risk_e2e",
    partnerId: benId,
    customerKey: "cus_risk_e2e",
    source: "manual",
  });
  await db.insert(commissionEntries).values({
    id: "ent_risk_e2e",
    partnerId: benId,
    referralId: "ref_risk_e2e",
    programId: program.id,
    kind: "earning",
    amount: 5000,
    currency: "usd",
    state: "pending",
    availableAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    paymentKey: "pay_risk_e2e",
    commissionableRevenue: 20000,
  });
  await db
    .update(commissionEntries)
    .set({ state: "approved", approvedAt: new Date() })
    .where(eq(commissionEntries.id, "ent_risk_e2e"));

  const owner = await signedIn("owner@acme.example.com");

  // The risk page: both hints, with evidence and what to check.
  await owner.goto("/admin/partners/risk");
  await expect(owner.getByRole("heading", { name: "Risk hints" })).toBeVisible();
  await expect(
    owner.getByText(
      "Another account uses the same payout details. That can be a family or a company.",
    ),
  ).toBeVisible();
  await expect(owner.getByText(/one-time mailbox domain \(mailinator\.com\)/)).toBeVisible();
  await expect(owner.getByRole("button", { name: "Check now" })).toBeVisible();

  // Dismiss Ada's hint with a note; it leaves the open list but stays under "All hints".
  const adaCard = owner.locator("section", {
    hasText: "Another account uses the same payout details",
  });
  await adaCard.getByRole("button", { name: "Dismiss" }).click();
  const dismissDialog = owner.getByRole("dialog");
  await expect(dismissDialog.getByRole("heading", { name: "Dismiss this hint?" })).toBeVisible();
  await dismissDialog.getByLabel("Note for your team (optional)").fill("Family account, checked.");
  await dismissDialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(
    owner.getByText(
      "Another account uses the same payout details. That can be a family or a company.",
    ),
  ).toHaveCount(0);
  await owner.getByRole("link", { name: "All hints" }).click();
  await expect(owner.getByText("Family account, checked.")).toBeVisible();
  await expect(owner.getByText("Dismissed", { exact: true })).toBeVisible();

  // Ben's partner page shows his open hint at the top, linking back to the risk page.
  await owner.goto(`/admin/partners/${benId}`);
  await expect(owner.getByText(/one-time mailbox domain \(mailinator\.com\)/)).toBeVisible();
  await owner.getByRole("link", { name: "View risk hints" }).click();
  await expect(owner.getByRole("heading", { name: "Risk hints" })).toBeVisible();

  // The payouts page labels Ben's payable row and links to the risk page.
  await owner.goto("/admin/payouts");
  await expect(owner.getByRole("link", { name: "Risk hint" })).toBeVisible();
  await owner.getByRole("link", { name: "Risk hint" }).click();
  await expect(owner.getByRole("heading", { name: "Risk hints" })).toBeVisible();

  // Suspend Ben from his hint: the dialog says what happens, and the hint is confirmed.
  const benCard = owner.locator("section", { hasText: "one-time mailbox domain" });
  await benCard.getByRole("button", { name: "Suspend partner" }).click();
  const suspendDialog = owner.getByRole("dialog");
  await expect(suspendDialog.getByRole("heading", { name: "Suspend Ben Example?" })).toBeVisible();
  await expect(suspendDialog.getByText(/marked confirmed/)).toBeVisible();
  await suspendDialog.getByRole("button", { name: "Suspend Ben Example", exact: true }).click();
  await expect(owner.getByText(/one-time mailbox domain \(mailinator\.com\)/)).toHaveCount(0);

  await owner.goto(`/admin/partners/${benId}`);
  await expect(owner.getByText("Suspended", { exact: true })).toBeVisible();
});
