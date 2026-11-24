import type { PaymentSettlement, RevenueLineItem } from "@betterrewards/core";
import type { StripeGateway } from "~/server/stripe/gateway";
import { createStripeClient } from "~/server/stripe/gateway";

// Synthetic Stripe test-mode events (no real account data), signed exactly like Stripe signs
// webhook deliveries, so the real signature verification runs in tests.

export const TEST_WEBHOOK_SECRET = "whsec_test_betterrewards_fixture_secret";
export const stripe = createStripeClient("sk_test_fixture_not_a_real_key");

let counter = 0;
const nextId = (prefix: string) => `${prefix}_test${String(++counter).padStart(8, "0")}`;

export function stripeEvent(type: string, object: Record<string, unknown>, createdAt: Date) {
  return {
    id: nextId("evt"),
    object: "event",
    api_version: "2026-11-18.endive",
    created: Math.floor(createdAt.getTime() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  };
}

export function signedRequest(
  event: object,
  url = "http://localhost:3000/api/stripe/webhook",
): Request {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: TEST_WEBHOOK_SECRET });
  return new Request(url, {
    method: "POST",
    headers: { "stripe-signature": header, "content-type": "application/json" },
    body: payload,
  });
}

export function invoicePaid(input: {
  id: string;
  customer: string;
  subscription: string;
  amount: number;
  product: string;
  paidAt: Date;
  billingReason: "subscription_create" | "subscription_cycle";
  currency?: string;
}) {
  const currency = input.currency ?? "usd";
  return {
    id: input.id,
    object: "invoice",
    customer: input.customer,
    currency,
    amount_paid: input.amount,
    billing_reason: input.billingReason,
    created: Math.floor(input.paidAt.getTime() / 1000),
    status: "paid",
    status_transitions: { paid_at: Math.floor(input.paidAt.getTime() / 1000) },
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: input.subscription },
    },
    discounts: [],
    lines: {
      object: "list",
      has_more: false,
      data: [
        {
          id: `il_${input.id}`,
          object: "line_item",
          amount: input.amount,
          currency,
          discount_amounts: [],
          taxes: [],
          pricing: {
            type: "price_details",
            price_details: { price: "price_pro_monthly", product: input.product },
          },
        },
      ],
    },
  };
}

export function chargeRefunded(input: {
  id: string;
  paymentIntent: string;
  amount: number;
  refunded: number;
  customer?: string;
  currency?: string;
}) {
  return {
    id: input.id,
    object: "charge",
    amount: input.amount,
    amount_refunded: input.refunded,
    currency: input.currency ?? "usd",
    payment_intent: input.paymentIntent,
    customer: input.customer ?? null,
    refunded: input.refunded >= input.amount,
  };
}

/** In-memory stand-in for the Stripe API reads made during processing. */
export class FakeStripeGateway implements StripeGateway {
  customerMetadata = new Map<string, Record<string, string>>();
  invoicePaymentIntents = new Map<string, string>();
  checkoutLineItems = new Map<string, RevenueLineItem[]>();
  paymentSettlements = new Map<string, PaymentSettlement>();
  charges = new Map<
    string,
    {
      amount: number;
      amountRefunded: number;
      paymentIntentId: string | null;
      customerId: string | null;
    }
  >();

  async listCheckoutLineItems(sessionId: string) {
    return this.checkoutLineItems.get(sessionId) ?? [];
  }
  async listInvoiceLines(): Promise<RevenueLineItem[]> {
    throw new Error("fixture invoices include all lines");
  }
  async getInvoicePaymentIntentId(invoiceId: string) {
    return this.invoicePaymentIntents.get(invoiceId) ?? null;
  }
  async getInvoicePromotionCodeIds() {
    return [];
  }
  async findCheckoutSessionForSubscription() {
    return null;
  }
  async getCustomerMetadata(customerId: string) {
    return this.customerMetadata.get(customerId) ?? {};
  }
  async getCharge(chargeId: string) {
    const charge = this.charges.get(chargeId);
    if (!charge) throw new Error(`unknown charge ${chargeId}`);
    return charge;
  }
  async getPaymentSettlement(paymentIntentId: string) {
    return this.paymentSettlements.get(paymentIntentId) ?? null;
  }
}
