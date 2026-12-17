import { commissionEntries } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { referralCodeForPartner } from "../support/db";
import { clickThrough } from "../support/journeys";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";
import {
  postWebBillingWebhook,
  seedWebBilling,
  standardWebhookHeaders,
} from "../support/web-billing";

// The Dodo Payments path with no external account: the connection is seeded straight into the
// shared store and Dodo's Standard Webhooks deliveries are signed locally, as
// `e2e/support/web-billing.ts` does for every web provider. Each test starts from a fresh
// instance (`freshInstance`).

const DODO_SECRET = `whsec_${Buffer.from("betterrewards-dodo-e2e-webhook-key").toString("base64")}`;
const PARTNER = { name: "Dana Dodo", email: "dana@example.com" };

function paymentEvent(input: {
  type?: string;
  paymentId: string;
  created: number;
  subscriptionId?: string;
  chargeType?: string;
  total?: number;
  metadata?: Record<string, string>;
}) {
  return {
    business_id: "bus_e2e_dodo",
    type: "payment.succeeded",
    timestamp: new Date(input.created).toISOString(),
    data: {
      payload_type: "Payment",
      payment_id: input.paymentId,
      total_amount: input.total ?? 20000,
      tax: 0,
      currency: "USD",
      customer: {
        customer_id: "cus_e2e_dodo",
        email: "buyer@example.com",
        name: "Buyer",
      },
      product_cart:
        input.chargeType === "new" || !input.subscriptionId
          ? [{ product_id: "prod_pro", quantity: 1 }]
          : null,
      metadata: input.metadata ?? {},
      created_at: new Date(input.created).toISOString(),
      status: "succeeded",
      charge_type: input.chargeType ?? null,
      subscription_id: input.subscriptionId ?? null,
      subscription_ids: input.subscriptionId ? [input.subscriptionId] : [],
    },
  };
}

function refundEvent(input: {
  refundId: string;
  paymentId: string;
  created: number;
  amount: number;
}) {
  return {
    business_id: "bus_e2e_dodo",
    type: "refund.succeeded",
    timestamp: new Date(input.created).toISOString(),
    data: {
      payload_type: "Refund",
      refund_id: input.refundId,
      payment_id: input.paymentId,
      amount: input.amount,
      currency: "USD",
      status: "succeeded",
      is_partial: false,
      is_refunded_by_ethoca: false,
      created_at: new Date(input.created).toISOString(),
      metadata: {},
      customer: { customer_id: "cus_e2e_dodo", email: "buyer@example.com", name: "Buyer" },
    },
  };
}

async function deliver(
  request: Parameters<typeof postWebBillingWebhook>[0],
  webhookId: string,
  event: unknown,
) {
  const body = JSON.stringify(event);
  const headers = standardWebhookHeaders({
    body,
    secret: DODO_SECRET,
    id: webhookId,
    timestamp: Math.floor(Date.now() / 1000),
  });
  const response = await postWebBillingWebhook(request, "dodo", { body, headers });
  expect(response.status(), await response.text()).toBe(200);
  return response;
}

test("a Dodo purchase, renewal and refund reflect in the admin and partner ledgers", async ({
  db,
  ownerId,
  page,
  request,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, { holdDays: 7 });
  const partnerId = await seedPartner(db, {
    programId: program.id,
    ownerId,
    ...PARTNER,
  });
  const code = await referralCodeForPartner(db, partnerId);
  if (!code) throw new Error("the partner has no referral code");
  await seedWebBilling(db, ownerId, "dodo", {
    apiKey: "dodo_test_e2e_1234",
    webhookSecret: DODO_SECRET,
    mode: "sandbox",
    webhookEndpointId: "whk_e2e",
  });

  const clickId = await clickThrough(page, db, partnerId, code);
  const now = Date.now();

  await deliver(
    request,
    "evt_e2e_purchase",
    paymentEvent({
      paymentId: "pay_e2e_1",
      created: now,
      subscriptionId: "sub_e2e",
      chargeType: "new",
      metadata: { betterrewards_referral: clickId },
    }),
  );
  await deliver(
    request,
    "evt_e2e_renewal",
    paymentEvent({
      paymentId: "pay_e2e_2",
      created: now + 2_000,
      subscriptionId: "sub_e2e",
      chargeType: "renewal",
      metadata: {},
    }),
  );

  // 25% of $200.00 = $50.00 for each payment, pending under the 7-day hold.
  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/commissions");
  await expect(owner.getByRole("row", { name: /Dana Dodo/ }).first()).toContainText("$50.00");
  const partner = await signedIn(PARTNER.email);
  await partner.goto("/portal/commissions");
  await expect(partner.getByText("$50.00").first()).toBeVisible();

  await deliver(
    request,
    "evt_e2e_refund",
    refundEvent({
      refundId: "rfd_e2e_1",
      paymentId: "pay_e2e_1",
      created: now + 3_000,
      amount: 20000,
    }),
  );

  // The pending refunded payment's commission is voided; the renewal still stands.
  await owner.reload();
  await expect(owner.getByRole("row", { name: /Dana Dodo/ }).first()).toContainText("$50.00");
  await partner.reload();
  await expect(partner.getByText("$50.00").first()).toBeVisible();
  const entries = await db
    .select({ kind: commissionEntries.kind, state: commissionEntries.state })
    .from(commissionEntries);
  expect(
    entries
      .filter((entry) => entry.kind === "earning")
      .map((entry) => entry.state)
      .toSorted(),
  ).toEqual(["pending", "void"]);
});

test("the Dodo setup page renders the webhook URL", async ({ db, ownerId, signedIn }) => {
  await seedFinishedSetup(db);
  await seedWebBilling(db, ownerId, "dodo", {
    apiKey: "dodo_test_e2e_1234",
    webhookSecret: DODO_SECRET,
    mode: "sandbox",
    webhookEndpointId: "whk_e2e",
  });
  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/dodo");
  await expect(owner.getByRole("heading", { name: "Dodo Payments" }).first()).toBeVisible();
  await expect(owner.getByText(/\/api\/webhooks\/billing\/dodo/).first()).toBeVisible();
  await expect(owner.getByText("betterrewards created and manages this endpoint.")).toBeVisible();
});
