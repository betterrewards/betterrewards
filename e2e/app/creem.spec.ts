import { createHmac } from "node:crypto";
import { expect, test } from "../fixtures";
import { ledgerTextForClick, referralCodeForPartner } from "../support/db";
import { env } from "../support/env";
import { clickThrough, PARTNER } from "../support/journeys";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";
import { postWebBillingWebhook, seedWebBilling } from "../support/web-billing";

// Creem's web path with no external account: a seeded connection, locally signed Creem webhooks
// (`creem-signature` = hex HMAC-SHA256 of the raw body, no timestamp) for a referred one-time
// purchase, a subscription renewal and a refund of the one-time payment, then the admin
// commissions page and the partner portal.

// Split so secret scanners skip the fake key.
const CREEM_SECRET = ["whsec", "creem", "e2e", "secret", "0123456789"].join("_");

function signCreem(body: string, secret = CREEM_SECRET): Record<string, string> {
  return {
    "creem-signature": createHmac("sha256", secret).update(body).digest("hex"),
  };
}

async function postCreem(
  request: Parameters<typeof postWebBillingWebhook>[0],
  event: Record<string, unknown>,
) {
  const body = JSON.stringify(event);
  return postWebBillingWebhook(request, "creem", {
    body,
    headers: { "content-type": "application/json", ...signCreem(body) },
  });
}

function creemE2eEvent(
  id: string,
  eventType: string,
  object: Record<string, unknown>,
  createdAt: Date,
) {
  return { id, eventType, created_at: createdAt.getTime(), object };
}

async function seedCreemMoneyPath(
  db: Parameters<typeof seedWebBilling>[0],
  ownerId: string,
  page: Parameters<typeof clickThrough>[0],
) {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, {
    name: "Creem Partner Program",
    holdDays: 7,
    webProductIds: [],
  });
  const partnerId = await seedPartner(db, {
    programId: program.id,
    ownerId,
    ...PARTNER,
  });
  await seedWebBilling(db, ownerId, "creem", {
    apiKey: "creem_test_e2e_fixture",
    webhookSecret: CREEM_SECRET,
    mode: "sandbox",
  });
  const code = await referralCodeForPartner(db, partnerId);
  if (!code) throw new Error("the approved partner has no referral code");
  const clickId = await clickThrough(page, db, partnerId, code);
  return { partnerId, clickId };
}

test("a one-time purchase, renewal and refund show on the admin and partner pages", async ({
  db,
  ownerId,
  page,
  request,
  signedIn,
}) => {
  const { clickId } = await seedCreemMoneyPath(db, ownerId, page);
  const now = new Date();
  const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  const oneTime = creemE2eEvent(
    "evt_e2e_creem_one",
    "checkout.completed",
    {
      id: "ch_e2e_creem",
      object: "checkout",
      status: "completed",
      metadata: { betterrewards_referral: clickId },
      customer: {
        id: "cust_e2e_creem",
        object: "customer",
        email: "buyer@example.com",
        metadata: null,
        mode: "test",
      },
      product: {
        id: "prod_e2e_creem",
        object: "product",
        name: "Creem Pro",
        price: 1000,
        currency: "USD",
        billing_type: "onetime",
        status: "active",
        mode: "test",
      },
      order: {
        object: "order",
        id: "ord_e2e_creem_one",
        customer: "cust_e2e_creem",
        product: "prod_e2e_creem",
        amount: 1000,
        sub_total: 1000,
        tax_amount: 210,
        discount_amount: 0,
        amount_due: 1210,
        amount_paid: 1210,
        status: "paid",
        type: "onetime",
        transaction: "tran_e2e_creem_one",
        currency: "USD",
        created_at: now.toISOString(),
        mode: "test",
      },
      discount: null,
      mode: "test",
    },
    now,
  );
  const oneResponse = await postCreem(request, oneTime);
  expect(oneResponse.ok()).toBe(true);
  expect(await oneResponse.json()).toMatchObject({
    outcomes: [{ result: "earned", amount: 250, currency: "usd" }],
  });

  const renewal = creemE2eEvent(
    "evt_e2e_creem_renewal",
    "subscription.paid",
    {
      id: "sub_e2e_creem",
      object: "subscription",
      product: {
        id: "prod_e2e_creem",
        object: "product",
        name: "Creem Pro",
        price: 1000,
        currency: "USD",
        billing_type: "recurring",
        status: "active",
        mode: "test",
      },
      customer: {
        id: "cust_e2e_creem",
        object: "customer",
        email: "buyer@example.com",
        metadata: null,
        mode: "test",
      },
      status: "active",
      created_at: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      current_period_start_date: now.toISOString(),
      current_period_end_date: periodEnd.toISOString(),
      metadata: { betterrewards_referral: clickId },
      discount: null,
      last_transaction_id: "tran_e2e_creem_renewal",
      last_transaction: {
        id: "tran_e2e_creem_renewal",
        object: "transaction",
        amount: 1000,
        amount_paid: 1210,
        tax_amount: 210,
        currency: "USD",
        type: "invoice",
        status: "paid",
        order: "ord_e2e_creem_renewal",
        subscription: "sub_e2e_creem",
        customer: null,
        period_start: now.getTime(),
        period_end: periodEnd.getTime(),
        created_at: now.getTime(),
        mode: "test",
      },
      mode: "test",
    },
    now,
  );
  const renewalResponse = await postCreem(request, renewal);
  expect(renewalResponse.ok()).toBe(true);
  expect(await renewalResponse.json()).toMatchObject({
    outcomes: [{ result: "earned", amount: 250, currency: "usd" }],
  });

  const refund = creemE2eEvent(
    "evt_e2e_creem_refund",
    "refund.created",
    {
      id: "ref_e2e_creem_one",
      object: "refund",
      status: "succeeded",
      refund_amount: 1210,
      refund_currency: "USD",
      reason: "requested_by_customer",
      transaction: {
        id: "tran_e2e_creem_one",
        object: "transaction",
        amount: 1000,
        amount_paid: 1210,
        tax_amount: 210,
        currency: "USD",
        type: "payment",
        status: "refunded",
        refunded_amount: 1210,
        order: "ord_e2e_creem_one",
        subscription: null,
        customer: "cust_e2e_creem",
        created_at: now.getTime(),
        mode: "test",
      },
      customer: {
        id: "cust_e2e_creem",
        object: "customer",
        email: "buyer@example.com",
        metadata: null,
        mode: "test",
      },
      created_at: now.getTime(),
      mode: "test",
    },
    now,
  );
  const refundResponse = await postCreem(request, refund);
  expect(refundResponse.ok()).toBe(true);
  expect(await refundResponse.json()).toMatchObject({ outcomes: [{ result: "voided" }] });

  await expect
    .poll(async () => (await ledgerTextForClick(db, clickId)).toSorted())
    .toEqual(["earning 250 pending", "earning 250 void refund"].toSorted());

  const owner = await signedIn(env.ownerEmail);
  await owner.goto("/admin/commissions");
  await expect(owner.getByRole("row", { name: /Pat Partner/ }).first()).toContainText("$2.50");

  const partner = await signedIn(PARTNER.email);
  await partner.goto("/portal/commissions");
  await expect(partner.getByText("$2.50").first()).toBeVisible();
});

test("the Creem setup page renders the webhook URL and required events", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  await seedWebBilling(db, ownerId, "creem", {
    apiKey: "creem_test_e2e_fixture",
    webhookSecret: CREEM_SECRET,
    mode: "sandbox",
  });
  const owner = await signedIn(env.ownerEmail);
  await owner.goto("/admin/creem");
  await expect(
    owner.getByText(`${env.appUrl}/api/webhooks/billing/creem`, { exact: true }),
  ).toBeVisible();
  await expect(owner.getByText("Events to send")).toBeVisible();
  await expect(owner.getByText("checkout.completed").first()).toBeVisible();
});
