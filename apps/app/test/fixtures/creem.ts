/**
 * Hand-written Creem webhook fixtures built from the documented payload shapes:
 * https://docs.creem.io/code/webhooks (checkout.completed, subscription.paid, subscription.trialing,
 * subscription.update, subscription.canceled/expired, refund.created, dispute.created) and
 * https://docs.creem.io/api-reference/endpoint/create-checkout (order, product, customer shapes).
 */

export const CREEM_TEST_WEBHOOK_SECRET = "whsec_creem_fixture_secret";

let counter = 0;
const nextId = (prefix: string) => `${prefix}_fixture${String(++counter).padStart(6, "0")}`;

export function creemEvent(
  eventType: string,
  object: Record<string, unknown>,
  at: Date,
  id = nextId("evt"),
) {
  return {
    id,
    eventType,
    created_at: at.getTime(),
    object,
  };
}

export function creemCustomer(input: {
  id: string;
  email?: string | null;
  metadata?: Record<string, unknown> | null;
  mode?: string;
}) {
  return {
    id: input.id,
    object: "customer",
    email: input.email ?? null,
    name: "Test Customer",
    metadata: input.metadata ?? null,
    country: "NL",
    external_id: null,
    created_at: "2024-10-11T09:16:48.557Z",
    updated_at: "2024-10-11T09:16:48.557Z",
    mode: input.mode ?? "test",
  };
}

export function creemProduct(input: {
  id: string;
  name?: string;
  price?: number;
  currency?: string;
  trialPeriodDays?: number | null;
  mode?: string;
}) {
  return {
    id: input.id,
    object: "product",
    name: input.name ?? "Creem Pro",
    description: "Test product",
    price: input.price ?? 1000,
    currency: input.currency ?? "USD",
    billing_type: "recurring",
    billing_period: "every-month",
    recurring_interval: "month",
    recurring_interval_count: 1,
    trial_period_days: input.trialPeriodDays ?? null,
    trial_price: null,
    status: "active",
    tax_mode: "exclusive",
    business_net_pricing: false,
    tax_category: "saas",
    default_success_url: "",
    created_at: "2024-10-11T11:50:00.182Z",
    updated_at: "2024-10-11T11:50:00.182Z",
    mode: input.mode ?? "test",
  };
}

export function creemOrder(input: {
  id?: string;
  customerId: string;
  productId: string;
  amountPaid: number;
  taxAmount: number;
  currency?: string;
  discountAmount?: number;
  transactionId?: string | null;
  type?: "onetime" | "recurring";
  mode?: string;
}) {
  const currency = input.currency ?? "USD";
  const discountAmount = input.discountAmount ?? 0;
  const priceBeforeDiscount = input.amountPaid - input.taxAmount + discountAmount;
  return {
    object: "order",
    id: input.id ?? nextId("ord"),
    customer: input.customerId,
    product: input.productId,
    amount: priceBeforeDiscount,
    currency,
    sub_total: priceBeforeDiscount,
    tax_amount: input.taxAmount,
    discount_amount: discountAmount,
    amount_due: input.amountPaid,
    amount_paid: input.amountPaid,
    status: "paid",
    type: input.type ?? "onetime",
    transaction: input.transactionId === undefined ? nextId("tran") : input.transactionId,
    created_at: "2024-10-12T11:58:33.097Z",
    updated_at: "2024-10-12T11:58:33.097Z",
    mode: input.mode ?? "test",
  };
}

export function creemDiscount(input: { id: string; discountCode?: string }) {
  return {
    id: input.id,
    discountCode: input.discountCode ?? "SAVE20",
    name: "Partner discount",
    type: "percentage",
    amount: 20,
    duration: "once",
  };
}

export function creemCheckoutCompleted(input: {
  customerId: string;
  email?: string | null;
  productId: string;
  amountPaid: number;
  taxAmount: number;
  currency?: string;
  discountAmount?: number;
  transactionId?: string;
  subscriptionId?: string | null;
  metadata?: Record<string, unknown> | null;
  discount?: { id: string; discountCode?: string } | null;
  customerMetadata?: Record<string, unknown> | null;
  mode?: string;
  checkoutId?: string;
  orderId?: string;
}) {
  const productId = input.productId;
  const isSubscription = Boolean(input.subscriptionId);
  const customer = creemCustomer({
    id: input.customerId,
    email: input.email,
    metadata: input.customerMetadata,
    mode: input.mode,
  });
  const order = creemOrder({
    id: input.orderId,
    customerId: input.customerId,
    productId,
    amountPaid: input.amountPaid,
    taxAmount: input.taxAmount,
    currency: input.currency,
    discountAmount: input.discountAmount,
    transactionId: input.transactionId,
    type: isSubscription ? "recurring" : "onetime",
    mode: input.mode,
  });
  const subscription = input.subscriptionId
    ? {
        id: input.subscriptionId,
        object: "subscription",
        product: creemProduct({ id: productId, mode: input.mode }),
        customer: input.customerId,
        collection_method: "charge_automatically",
        status: "active",
        current_period_start_date: "2024-10-12T11:58:38.000Z",
        current_period_end_date: "2024-11-12T11:58:38.000Z",
        canceled_at: null,
        created_at: "2024-10-12T11:58:45.425Z",
        updated_at: "2024-10-12T11:58:45.425Z",
        metadata: input.metadata ?? null,
        mode: input.mode ?? "test",
      }
    : null;
  return {
    id: input.checkoutId ?? nextId("ch"),
    object: "checkout",
    request_id: "test-request",
    order,
    product: creemProduct({ id: productId, mode: input.mode }),
    subscription,
    units: 1,
    customer,
    custom_fields: [],
    status: "completed",
    metadata: input.metadata ?? null,
    discount: input.discount ? creemDiscount(input.discount) : null,
    mode: input.mode ?? "test",
  };
}

export function creemSubscription(input: {
  subscriptionId: string;
  customerId: string;
  email?: string | null;
  productId: string;
  status?: string;
  createdAt: Date;
  periodEnd?: Date;
  metadata?: Record<string, unknown> | null;
  discount?: { id: string; discountCode?: string } | null;
  customerMetadata?: Record<string, unknown> | null;
  mode?: string;
  lastTransaction?: {
    id: string;
    amountPaid: number;
    taxAmount: number;
    currency?: string;
    status?: string;
    createdAt?: Date;
    subscriptionId?: string;
  } | null;
}) {
  const currency = input.lastTransaction?.currency ?? "USD";
  const net = input.lastTransaction
    ? input.lastTransaction.amountPaid - input.lastTransaction.taxAmount
    : 0;
  const transaction = input.lastTransaction
    ? {
        id: input.lastTransaction.id,
        object: "transaction",
        amount: net,
        amount_paid: input.lastTransaction.amountPaid,
        currency,
        type: "invoice",
        tax_country: "NL",
        tax_amount: input.lastTransaction.taxAmount,
        status: input.lastTransaction.status ?? "paid",
        refunded_amount: null,
        order: nextId("ord"),
        subscription: input.lastTransaction.subscriptionId ?? input.subscriptionId,
        customer: null,
        description: "Subscription payment",
        period_start: input.createdAt.getTime(),
        period_end: (input.periodEnd ?? input.createdAt).getTime(),
        created_at: (input.lastTransaction.createdAt ?? input.createdAt).getTime(),
        mode: input.mode ?? "test",
      }
    : null;
  return {
    id: input.subscriptionId,
    object: "subscription",
    product: creemProduct({ id: input.productId, currency, mode: input.mode }),
    customer: creemCustomer({
      id: input.customerId,
      email: input.email,
      metadata: input.customerMetadata,
      mode: input.mode,
    }),
    items: [
      {
        object: "subscription_item",
        id: nextId("sitem"),
        product_id: input.productId,
        price_id: nextId("pprice"),
        units: 1,
        created_at: input.createdAt.toISOString(),
        updated_at: input.createdAt.toISOString(),
        mode: input.mode ?? "test",
      },
    ],
    collection_method: "charge_automatically",
    status: input.status ?? "active",
    last_transaction_id: input.lastTransaction?.id ?? null,
    last_transaction: transaction,
    last_transaction_date: input.createdAt.toISOString(),
    next_transaction_date: input.periodEnd?.toISOString() ?? null,
    current_period_start_date: input.createdAt.toISOString(),
    current_period_end_date: (input.periodEnd ?? input.createdAt).toISOString(),
    canceled_at: input.status === "canceled" ? input.createdAt.toISOString() : null,
    created_at: input.createdAt.toISOString(),
    updated_at: input.createdAt.toISOString(),
    metadata: input.metadata ?? null,
    discount: input.discount ? creemDiscount(input.discount) : null,
    mode: input.mode ?? "test",
  };
}

export function creemRefund(input: {
  refundId?: string;
  transactionId: string;
  amountPaid: number;
  taxAmount: number;
  refundAmount: number;
  currency?: string;
  status?: string;
  reason?: string;
  customerId?: string;
  subscriptionId?: string | null;
  mode?: string;
}) {
  const currency = input.currency ?? "USD";
  const transaction = {
    id: input.transactionId,
    object: "transaction",
    amount: input.amountPaid - input.taxAmount,
    amount_paid: input.amountPaid,
    currency,
    type: input.subscriptionId ? "invoice" : "payment",
    tax_country: "NL",
    tax_amount: input.taxAmount,
    status: "refunded",
    refunded_amount: input.refundAmount,
    order: nextId("ord"),
    subscription: input.subscriptionId ?? null,
    customer: input.customerId ?? null,
    description: "Payment",
    period_start: 1728734318000,
    period_end: 1731412718000,
    created_at: 1728734327109,
    mode: input.mode ?? "test",
  };
  return {
    id: input.refundId ?? nextId("ref"),
    object: "refund",
    status: input.status ?? "succeeded",
    refund_amount: input.refundAmount,
    refund_currency: currency,
    reason: input.reason ?? "requested_by_customer",
    transaction,
    subscription: input.subscriptionId ?? null,
    checkout: null,
    order: null,
    customer: input.customerId ? creemCustomer({ id: input.customerId, mode: input.mode }) : null,
    created_at: Date.now(),
    mode: input.mode ?? "test",
  };
}

export function creemDispute(input: {
  disputeId?: string;
  transactionId: string;
  amountPaid: number;
  taxAmount: number;
  disputeAmount: number;
  currency?: string;
  customerId?: string;
  subscriptionId?: string | null;
  mode?: string;
}) {
  const currency = input.currency ?? "EUR";
  return {
    id: input.disputeId ?? nextId("disp"),
    object: "dispute",
    amount: input.disputeAmount,
    currency,
    transaction: {
      id: input.transactionId,
      object: "transaction",
      amount: input.amountPaid - input.taxAmount,
      amount_paid: input.amountPaid,
      currency,
      type: "payment",
      tax_country: "NL",
      tax_amount: input.taxAmount,
      status: "chargeback",
      refunded_amount: input.disputeAmount,
      order: nextId("ord"),
      subscription: input.subscriptionId ?? null,
      customer: input.customerId ?? null,
      description: "Payment",
      period_start: 1750941201000,
      period_end: 1753533201000,
      created_at: 1750941205659,
      mode: input.mode ?? "test",
    },
    subscription: input.subscriptionId ?? null,
    checkout: null,
    order: null,
    customer: input.customerId ? creemCustomer({ id: input.customerId, mode: input.mode }) : null,
    created_at: 1750941264728,
    mode: input.mode ?? "test",
  };
}
