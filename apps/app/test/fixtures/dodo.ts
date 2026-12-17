import type {
  DodoDispute,
  DodoPayment,
  DodoRefund,
  DodoSubscription,
  DodoWebhookEnvelope,
} from "@betterrewards/dodo";

// Dodo Payments webhook fixtures. Documents followed:
// - Payment: https://docs.dodopayments.com/developer-resources/webhooks/intents/payment
// - Subscription: https://docs.dodopayments.com/developer-resources/webhooks/intents/subscription
// - Refund: https://docs.dodopayments.com/developer-resources/webhooks/intents/refund
// - Dispute: https://docs.dodopayments.com/developer-resources/webhooks/intents/dispute
// - Standard Webhooks: https://docs.dodopayments.com/developer-resources/webhooks#verifying-signatures
// - Events: https://docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide
export const DODO_TEST_SECRET = `whsec_${Buffer.from("betterrewards-dodo-test-webhook-key").toString("base64")}`;
export const DODO_BASE = new Date("2026-06-10T08:00:00.000Z");
export const dodoAt = (offsetMs = 0): Date => new Date(DODO_BASE.getTime() + offsetMs);

export function dodoEvent<T>(
  type: string,
  payloadType: string,
  data: T,
  timestamp = DODO_BASE,
): DodoWebhookEnvelope<T & { payload_type: string }> {
  return {
    business_id: "bus_test_dodo",
    type,
    timestamp: timestamp.toISOString(),
    data: { payload_type: payloadType, ...data },
  };
}

export function dodoPayment(overrides: Partial<DodoPayment> = {}): DodoPayment {
  return {
    payment_id: "pay_test_1",
    total_amount: 2000,
    tax: 0,
    currency: "USD",
    customer: {
      customer_id: "cus_test_1",
      email: "buyer@example.com",
      name: "Test Buyer",
    },
    product_cart: [{ product_id: "prod_pro", quantity: 1 }],
    metadata: {},
    created_at: DODO_BASE.toISOString(),
    status: "succeeded",
    charge_type: null,
    subscription_id: null,
    subscription_ids: [],
    ...overrides,
  };
}

export function paymentSucceeded(
  payment: Partial<DodoPayment> = {},
  at: Date = DODO_BASE,
  type = "payment.succeeded",
) {
  const full = dodoPayment({ created_at: at.toISOString(), ...payment });
  return dodoEvent(type, "Payment", full, at);
}

export function dodoRefund(overrides: Partial<DodoRefund> = {}): DodoRefund {
  return {
    refund_id: "rfd_test_1",
    payment_id: "pay_test_1",
    amount: 2000,
    currency: "USD",
    status: "succeeded",
    is_partial: false,
    created_at: DODO_BASE.toISOString(),
    metadata: {},
    ...overrides,
  };
}

export function refundSucceeded(
  refund: Partial<DodoRefund> = {},
  at: Date = DODO_BASE,
  type = "refund.succeeded",
) {
  const full = dodoRefund({ created_at: at.toISOString(), ...refund });
  return dodoEvent(type, "Refund", full, at);
}

export function dodoDispute(overrides: Partial<DodoDispute> = {}): DodoDispute {
  return {
    dispute_id: "dsp_test_1",
    payment_id: "pay_test_1",
    amount: "20.00",
    currency: "USD",
    dispute_status: "dispute_opened",
    dispute_stage: "dispute",
    created_at: DODO_BASE.toISOString(),
    ...overrides,
  };
}

export function disputeEvent(
  type: string,
  dispute: Partial<DodoDispute> = {},
  at: Date = DODO_BASE,
) {
  const full = dodoDispute({ created_at: at.toISOString(), ...dispute });
  return dodoEvent(type, "Dispute", full, at);
}

export function dodoSubscription(overrides: Partial<DodoSubscription> = {}): DodoSubscription {
  return {
    subscription_id: "sub_test_1",
    product_id: "prod_pro",
    status: "active",
    metadata: {},
    customer: {
      customer_id: "cus_test_1",
      email: "buyer@example.com",
      name: "Test Buyer",
    },
    created_at: DODO_BASE.toISOString(),
    next_billing_date: dodoAt(30 * 86_400_000).toISOString(),
    ...overrides,
  };
}

export function subscriptionEvent(
  type: string,
  subscription: Partial<DodoSubscription> = {},
  at: Date = DODO_BASE,
) {
  const full = dodoSubscription(subscription);
  return dodoEvent(type, "Subscription", full, at);
}
