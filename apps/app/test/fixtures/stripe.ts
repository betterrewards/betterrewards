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

export function checkoutSessionCompleted(input: {
  id: string;
  mode: "payment" | "subscription";
  paymentIntent?: string | null;
  customer?: string | null;
  clientReferenceId?: string | null;
  metadata?: Record<string, string>;
  customerEmail?: string | null;
  currency?: string;
  paymentStatus?: "paid" | "unpaid" | "no_payment_required";
  createdAt: Date;
}) {
  return {
    id: input.id,
    object: "checkout.session",
    mode: input.mode,
    status: "complete",
    payment_status: input.paymentStatus ?? "paid",
    customer: input.customer ?? null,
    client_reference_id: input.clientReferenceId ?? null,
    metadata: input.metadata ?? {},
    customer_email: input.customerEmail ?? null,
    customer_details: input.customerEmail ? { email: input.customerEmail } : null,
    currency: input.currency ?? "usd",
    payment_intent: input.paymentIntent ?? null,
    subscription: null,
    discounts: [],
    created: Math.floor(input.createdAt.getTime() / 1000),
  };
}

export function paymentIntentSucceeded(input: {
  id: string;
  amount: number;
  amountReceived?: number;
  currency?: string;
  customer?: string | null;
  metadata?: Record<string, string>;
  receiptEmail?: string | null;
  invoice?: string | null;
  createdAt: Date;
}) {
  return {
    id: input.id,
    object: "payment_intent",
    status: "succeeded",
    amount: input.amount,
    amount_received: input.amountReceived ?? input.amount,
    currency: input.currency ?? "usd",
    customer: input.customer ?? null,
    metadata: input.metadata ?? {},
    receipt_email: input.receiptEmail ?? null,
    ...(input.invoice ? { invoice: input.invoice } : {}),
    created: Math.floor(input.createdAt.getTime() / 1000),
  };
}

/** In-memory stand-in for the Stripe API reads made during processing. */
export class FakeStripeGateway implements StripeGateway {
  customerMetadata = new Map<string, Record<string, string>>();
  customerEmails = new Map<string, string>();
  invoicePaymentIntents = new Map<string, string>();
  checkoutPaymentIntents = new Set<string>();
  invoiceManagedPaymentIntents = new Set<string>();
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
  async getCustomerEmail(customerId: string) {
    return this.customerEmails.get(customerId) ?? null;
  }
  async getCharge(chargeId: string) {
    const charge = this.charges.get(chargeId);
    if (!charge) throw new Error(`unknown charge ${chargeId}`);
    return charge;
  }
  async getPaymentSettlement(paymentIntentId: string) {
    return this.paymentSettlements.get(paymentIntentId) ?? null;
  }
  async hasCheckoutSessionForPaymentIntent(paymentIntentId: string) {
    return this.checkoutPaymentIntents.has(paymentIntentId);
  }
  async hasInvoiceForPaymentIntent(paymentIntentId: string) {
    if (this.invoiceManagedPaymentIntents.has(paymentIntentId)) return true;
    for (const pi of this.invoicePaymentIntents.values()) {
      if (pi === paymentIntentId) return true;
    }
    return false;
  }
}
