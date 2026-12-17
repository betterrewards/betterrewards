import { expect, test } from "../fixtures";
import { ledgerTextForClick, referralCodeForPartner } from "../support/db";
import { clickThrough, PARTNER } from "../support/journeys";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";
import {
  postWebBillingWebhook,
  seedWebBilling,
  standardWebhookHeaders,
} from "../support/web-billing";

// The Polar money path with no external account: the connection is seeded, Polar-shaped
// webhooks are signed locally, and the admin and partner pages show the commission.

const WEBHOOK_SECRET = `whsec_${Buffer.alloc(32, 23).toString("base64")}`;

function signPolar(body: unknown, webhookId: string) {
  const raw = JSON.stringify(body);
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    body: raw,
    headers: standardWebhookHeaders({
      body: raw,
      secret: WEBHOOK_SECRET,
      id: webhookId,
      timestamp,
    }),
  };
}

function polarEnvelope(type: string, data: unknown) {
  return {
    type,
    timestamp: new Date().toISOString(),
    api_version: "2026-10",
    data,
  };
}

function polarOrder(input: {
  id: string;
  customerId: string;
  clickId?: string;
  billingReason?: string;
  subscriptionId?: string;
  subscription?: Record<string, unknown>;
  amount?: number;
}) {
  const amount = input.amount ?? 20_000;
  const metadata = input.clickId ? { betterrewards_referral: input.clickId } : {};
  return {
    id: input.id,
    created_at: new Date().toISOString(),
    status: "paid",
    paid: true,
    subtotal_amount: amount,
    discount_amount: 0,
    net_amount: amount,
    tax_amount: 0,
    total_amount: amount,
    applied_balance_amount: 0,
    due_amount: 0,
    refunded_amount: 0,
    refunded_tax_amount: 0,
    currency: "usd",
    billing_reason: input.billingReason ?? "purchase",
    customer_id: input.customerId,
    product_id: "prod_polar_pro",
    discount_id: null,
    subscription_id: input.subscriptionId ?? null,
    checkout_id: "chk_polar_e2e",
    metadata,
    customer: {
      id: input.customerId,
      external_id: null,
      email: "buyer@polar-e2e.example.com",
      name: "Polar Buyer",
      metadata: {},
    },
    product: { id: "prod_polar_pro", name: "Polar Pro", is_archived: false },
    discount: null,
    subscription: input.subscription ?? null,
    items: [
      {
        id: "item_polar_e2e",
        label: "Polar Pro",
        amount,
        tax_amount: 0,
        proration: false,
        product_price_id: "price_polar_e2e",
      },
    ],
    description: "Polar Pro",
    refundable_amount: amount,
    refundable_tax_amount: 0,
  };
}

test("a referred Polar purchase and renewal show in admin and partner pages; a refund voids the earning", async ({
  db,
  ownerId,
  page,
  request,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, { holdDays: 7 });
  const partnerId = await seedPartner(db, { programId: program.id, ownerId, ...PARTNER });
  const code = await referralCodeForPartner(db, partnerId);
  if (!code) throw new Error("partner has no referral code");
  await seedWebBilling(db, ownerId, "polar", {
    apiKey: "polar_oat_e2e",
    webhookSecret: WEBHOOK_SECRET,
  });
  const clickId = await clickThrough(page, db, partnerId, code);

  const orderId = "ord_polar_e2e_1";
  const orderBody = polarEnvelope(
    "order.paid",
    polarOrder({ id: orderId, customerId: "cus_polar_e2e_1", clickId }),
  );
  const signedOrder = signPolar(orderBody, "evt_polar_e2e_order_1");
  const paid = await postWebBillingWebhook(request, "polar", signedOrder);
  expect(paid.status()).toBe(200);
  expect(await paid.json()).toMatchObject({
    outcomes: [{ result: "earned", amount: 5000 }],
  });

  const subscription = {
    id: "sub_polar_e2e_1",
    created_at: new Date().toISOString(),
    status: "active",
    started_at: new Date().toISOString(),
    current_period_start: new Date().toISOString(),
    current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    trial_start: null,
    trial_end: null,
    cancel_at_period_end: false,
    canceled_at: null,
    ends_at: null,
    ended_at: null,
    customer_id: "cus_polar_e2e_1",
    product_id: "prod_polar_pro",
    discount_id: null,
    metadata: {},
  };
  const renewalId = "ord_polar_e2e_2";
  const renewalBody = polarEnvelope(
    "order.paid",
    polarOrder({
      id: renewalId,
      customerId: "cus_polar_e2e_1",
      billingReason: "subscription_cycle",
      subscriptionId: "sub_polar_e2e_1",
      subscription,
    }),
  );
  const signedRenewal = signPolar(renewalBody, "evt_polar_e2e_order_2");
  const renewed = await postWebBillingWebhook(request, "polar", signedRenewal);
  expect(renewed.status()).toBe(200);
  expect(await renewed.json()).toMatchObject({
    outcomes: [{ result: "earned", amount: 5000 }],
  });
  expect((await ledgerTextForClick(db, clickId)).toSorted((a, b) => a.localeCompare(b))).toEqual([
    "earning 5000 pending",
    "earning 5000 pending",
  ]);

  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/commissions");
  const ownerRows = owner.getByRole("row", { name: /Pat Partner/ });
  await expect(ownerRows).toHaveCount(2);
  await expect(ownerRows.first()).toContainText("$50.00");

  const partner = await signedIn(PARTNER.email);
  await partner.goto("/portal/commissions");
  await expect(partner.getByText("$50.00").first()).toBeVisible();

  const refundBody = polarEnvelope("refund.created", {
    id: "ref_polar_e2e_1",
    created_at: new Date().toISOString(),
    status: "succeeded",
    reason: "customer_request",
    amount: 20_000,
    tax_amount: 0,
    currency: "usd",
    order_id: renewalId,
    subscription_id: "sub_polar_e2e_1",
    customer_id: "cus_polar_e2e_1",
  });
  const signedRefund = signPolar(refundBody, "evt_polar_e2e_refund_1");
  const refunded = await postWebBillingWebhook(request, "polar", signedRefund);
  expect(refunded.status()).toBe(200);
  expect(await refunded.json()).toMatchObject({
    outcomes: [{ result: "voided" }],
  });
  expect((await ledgerTextForClick(db, clickId)).toSorted((a, b) => a.localeCompare(b))).toEqual([
    "earning 5000 pending",
    "earning 5000 void refund",
  ]);
});

test("the Polar setup page renders with the webhook URL and required events", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  await seedWebBilling(db, ownerId, "polar", {
    apiKey: "polar_oat_e2e",
    webhookSecret: WEBHOOK_SECRET,
    webhookEndpointId: "ep_polar_e2e",
  });
  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/polar");
  await expect(owner.getByRole("heading", { name: "Polar" })).toBeVisible();
  const webhookUrl = `${process.env.APP_URL ?? "http://localhost:3201"}/api/webhooks/billing/polar`;
  await expect(owner.getByText(webhookUrl)).toBeVisible();
  await expect(owner.getByText("order.paid")).toBeVisible();
  await expect(owner.getByText("refund.created")).toBeVisible();
  await expect(owner.getByText("betterrewards created and manages this endpoint.")).toBeVisible();
});
