import { createHmac } from "node:crypto";
import { expect, test } from "../fixtures";
import { referralCodeForPartner } from "../support/db";
import { env } from "../support/env";
import { clickThrough, PARTNER } from "../support/journeys";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";
import { postWebBillingWebhook, seedWebBilling } from "../support/web-billing";

// Paddle Billing in the browser gate: the setup page shows the instance's webhook URL and
// required events, and locally signed Paddle deliveries (no Paddle account) earn, renew and
// refund commissions the owner and partner both see.

const WEBHOOK_SECRET = "pdl_ntfset_e2e_webhook_secret_0123456789";
const API_KEY = "pdl_sdbx_apikey_e2e_fixture_000000";

function paddleHeaders(body: string, secret: string): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", secret).update(`${timestamp}:${body}`).digest("hex");
  return { "paddle-signature": `ts=${timestamp};h1=${h1}` };
}

function event(type: string, id: string, data: Record<string, unknown>, at: Date) {
  return {
    event_id: id,
    event_type: type,
    occurred_at: at.toISOString(),
    notification_id: `ntf_${id}`,
    data,
  };
}

function transaction(input: {
  id: string;
  customerId: string;
  subscriptionId: string | null;
  origin: string;
  clickId: string | null;
  amount: number;
  at: Date;
}) {
  const total = String(input.amount);
  return {
    id: input.id,
    status: "completed",
    customer_id: input.customerId,
    subscription_id: input.subscriptionId,
    currency_code: "USD",
    origin: input.origin,
    discount_id: null,
    custom_data: input.clickId ? { betterrewards_referral: input.clickId } : null,
    created_at: input.at.toISOString(),
    updated_at: input.at.toISOString(),
    billed_at: input.at.toISOString(),
    billing_period: null,
    details: {
      totals: {
        subtotal: total,
        discount: "0",
        tax: "0",
        total,
        grand_total: total,
        credit: "0",
        balance: total,
        fee: "0",
        earnings: total,
        currency_code: "USD",
      },
      line_items: [
        {
          id: `txnitm_${input.id}`,
          price_id: "pri_e2e_paddle",
          quantity: 1,
          tax_rate: "0",
          product: { id: "pro_e2e_paddle", name: "Paddle E2E Pro" },
          totals: { subtotal: total, discount: "0", tax: "0", total },
        },
      ],
    },
  };
}

test("the Paddle setup page renders with the webhook URL and required events", async ({
  db,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  await seedWebBilling(db, ownerId, "paddle", {
    apiKey: API_KEY,
    webhookSecret: WEBHOOK_SECRET,
    mode: "sandbox",
  });
  const owner = await signedIn(env.ownerEmail);
  await owner.goto("/admin/paddle");

  await expect(owner.getByRole("heading", { name: "Paddle" })).toBeVisible();
  await expect(owner.getByText(`${env.appUrl}/api/webhooks/billing/paddle`)).toBeVisible();
  await expect(owner.getByText("transaction.completed", { exact: true })).toBeVisible();
  await expect(owner.getByText("Webhook URL")).toBeVisible();
});

test("locally signed Paddle webhooks earn, renew and refund commissions shown to the owner and partner", async ({
  db,
  ownerId,
  page,
  request,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, {
    name: "Paddle E2E Program",
    destinationUrl: "https://www.saas.example.com/",
    rate: { type: "percent", bps: 2500 },
    duration: { kind: "lifetime" },
    holdDays: 7,
    webProductIds: [],
  });
  const partnerId = await seedPartner(db, {
    programId: program.id,
    ownerId,
    ...PARTNER,
  });
  await seedWebBilling(db, ownerId, "paddle", {
    apiKey: API_KEY,
    webhookSecret: WEBHOOK_SECRET,
    mode: "sandbox",
  });
  const code = await referralCodeForPartner(db, partnerId);
  if (!code) throw new Error("the partner has no referral code");

  // A visitor clicks the partner's link (the snippet records the click and returns its id).
  const clickId = await clickThrough(page, db, partnerId, code);
  expect(clickId).toMatch(/^clk_/);

  const firstAt = new Date();
  const first = event(
    "transaction.completed",
    "evt_e2e_paddle_1",
    transaction({
      id: "txn_e2e_paddle_1",
      customerId: "ctm_e2e_paddle_1",
      subscriptionId: "sub_e2e_paddle_1",
      origin: "web",
      clickId,
      amount: 4000,
      at: firstAt,
    }),
    firstAt,
  );
  const renewalAt = new Date(firstAt.getTime() + 30 * 24 * 60 * 60 * 1000);
  const renewal = event(
    "transaction.completed",
    "evt_e2e_paddle_2",
    transaction({
      id: "txn_e2e_paddle_2",
      customerId: "ctm_e2e_paddle_1",
      subscriptionId: "sub_e2e_paddle_1",
      origin: "subscription_recurring",
      clickId: null,
      amount: 4000,
      at: renewalAt,
    }),
    renewalAt,
  );
  const refundAt = new Date(firstAt.getTime() + 60_000);
  const refund = event(
    "adjustment.created",
    "evt_e2e_paddle_3",
    {
      id: "adj_e2e_paddle_1",
      action: "refund",
      type: "partial",
      transaction_id: "txn_e2e_paddle_1",
      subscription_id: "sub_e2e_paddle_1",
      customer_id: "ctm_e2e_paddle_1",
      reason: "requested_by_customer",
      currency_code: "USD",
      status: "approved",
      items: [],
      totals: {
        subtotal: "2000",
        tax: "0",
        total: "2000",
        fee: "0",
        earnings: "2000",
        currency_code: "USD",
      },
      created_at: refundAt.toISOString(),
      updated_at: refundAt.toISOString(),
    },
    refundAt,
  );

  for (const body of [first, renewal, refund]) {
    const response = await postWebBillingWebhook(request, "paddle", {
      body,
      headers: paddleHeaders(JSON.stringify(body), WEBHOOK_SECRET),
    });
    expect(response.status(), await response.text()).toBe(200);
  }

  const owner = await signedIn(env.ownerEmail);
  await owner.goto("/admin/commissions");
  const partnerRows = owner.getByRole("row", { name: /Pat Partner/ });
  await expect(partnerRows.filter({ hasText: "$10.00" }).first()).toBeVisible();
  await expect(partnerRows.filter({ hasText: "-$5.00" }).first()).toBeVisible();

  const partner = await signedIn(PARTNER.email);
  await partner.goto("/portal/payouts");
  await expect(partner.getByText("$10.00").first()).toBeVisible();
  await expect(partner.getByText("-$5.00").first()).toBeVisible();
});
