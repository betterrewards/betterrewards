import { createHmac } from "node:crypto";
import type {
  PaddleDiscount,
  PaddleNotificationSetting,
  PaddleProduct,
} from "~/server/billing/providers/paddle/client";
import type { PaddleSubscription } from "@betterrewards/paddle";

// Paddle Billing payload builders and a hand-written fake of the Paddle API used by the
// integration and unit suites. Shapes follow the documented examples:
// - transaction.completed:
//   https://developer.paddle.com/webhooks/transactions/transaction-completed
// - adjustment.created / adjustment.updated:
//   https://developer.paddle.com/webhooks/adjustments/adjustment-created
//   https://developer.paddle.com/webhooks/adjustments/adjustment-updated
// - subscription.updated / subscription.canceled:
//   https://developer.paddle.com/webhooks/subscriptions/subscription-updated
//   https://developer.paddle.com/webhooks/subscriptions/subscription-canceled
// - Products/prices, discounts, notification settings and customers:
//   https://developer.paddle.com/api-reference/products/list-products
//   https://developer.paddle.com/api-reference/discounts/create-discount
//   https://developer.paddle.com/api-reference/notification-settings/create-notification-setting
//   https://developer.paddle.com/api-reference/customers/get-customer

export const PADDLE_TEST_WEBHOOK_SECRET = "pdl_ntfset_test_destination_secret_123456";
export const PADDLE_TEST_API_KEY = "pdl_sdbx_apikey_fixture_not_a_real_key_000000";
export const PADDLE_WRONG_API_KEY = "pdl_sdbx_apikey_wrong_key_0000000000000000000000";

let eventSequence = 0;
export function nextPaddleEventId(): string {
  eventSequence += 1;
  return `evt_${String(eventSequence).padStart(26, "0")}`;
}

export function paddleSignatureHeaders(input: {
  body: string;
  secret: string;
  timestamp: number;
}): Record<string, string> {
  const h1 = createHmac("sha256", input.secret)
    .update(`${input.timestamp}:${input.body}`)
    .digest("hex");
  return { "paddle-signature": `ts=${input.timestamp};h1=${h1}` };
}

export type PaddleWebhookPost = {
  body: string | Record<string, unknown>;
  secret?: string;
  now?: Date;
  timestamp?: number;
  eventId?: string;
  url?: string;
  headers?: Record<string, string>;
};

/** A Paddle-signed POST to the webhook handler (or another path), ready for ingest functions. */
export function paddleWebhookRequest(input: PaddleWebhookPost): Request {
  const body = typeof input.body === "string" ? input.body : JSON.stringify(input.body);
  const timestamp = input.timestamp ?? Math.floor((input.now ?? new Date()).getTime() / 1000);
  const signed = paddleSignatureHeaders({
    body,
    secret: input.secret ?? PADDLE_TEST_WEBHOOK_SECRET,
    timestamp,
  });
  return new Request(input.url ?? "https://rewards.example.com/api/webhooks/billing/paddle", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...signed,
      ...input.headers,
    },
    body,
  });
}

export function paddleEvent<T>(
  eventType: string,
  data: T,
  occurredAt: Date,
  eventId = nextPaddleEventId(),
  notificationId = "ntf_01hv8x2azy7scaan4s0eb0273x",
) {
  return {
    event_id: eventId,
    event_type: eventType,
    occurred_at: occurredAt.toISOString(),
    notification_id: notificationId,
    data,
  };
}

export type PaddleLineFixture = {
  productId?: string | null;
  productName?: string;
  subtotal: number;
  discount?: number;
  tax?: number;
  quantity?: number;
};

/**
 * A completed transaction as in the documented `transaction.completed` payload. Amounts are
 * minor units; line total = subtotal - discount + tax.
 */
export function paddleTransactionFixture(input: {
  id: string;
  customerId: string;
  lines: readonly PaddleLineFixture[];
  subscriptionId?: string | null;
  origin?: string;
  currencyCode?: string;
  discountId?: string | null;
  customData?: Record<string, unknown> | null;
  createdAt?: Date;
  billingPeriod?: { starts_at: string; ends_at: string } | null;
  status?: string;
}) {
  const createdAt = (input.createdAt ?? new Date("2026-06-10T08:00:00.000Z")).toISOString();
  const lineItems = input.lines.map((line, index) => {
    const subtotal = line.subtotal;
    const discount = line.discount ?? 0;
    const tax = line.tax ?? 0;
    const total = subtotal - discount + tax;
    const quantity = line.quantity ?? 1;
    return {
      id: `txnitm_${input.id.replace(/^txn_/, "")}_${index + 1}`,
      price_id: `pri_${input.id.replace(/^txn_/, "")}_${index + 1}`,
      quantity,
      tax_rate: "0.1",
      product:
        line.productId === null
          ? null
          : {
              id: line.productId ?? "pro_fixture_a",
              name: line.productName ?? "Fixture Pro",
            },
      totals: {
        subtotal: String(subtotal),
        discount: String(discount),
        tax: String(tax),
        total: String(total),
      },
      unit_totals: {
        subtotal: String(Math.round(subtotal / quantity)),
        discount: String(Math.round(discount / quantity)),
        tax: String(Math.round(tax / quantity)),
        total: String(Math.round(total / quantity)),
      },
      proration: null,
    };
  });
  const sum = (pick: (line: PaddleLineFixture) => number) =>
    input.lines.reduce((total, line) => total + pick(line), 0);
  const subtotal = sum((line) => line.subtotal);
  const discount = sum((line) => line.discount ?? 0);
  const tax = sum((line) => line.tax ?? 0);
  const total = subtotal - discount + tax;
  const currency = input.currencyCode ?? "USD";
  return {
    id: input.id,
    status: input.status ?? "completed",
    customer_id: input.customerId,
    subscription_id: input.subscriptionId ?? null,
    currency_code: currency,
    origin: input.origin ?? "web",
    discount_id: input.discountId ?? null,
    custom_data: input.customData ?? null,
    collection_mode: "automatic",
    created_at: createdAt,
    updated_at: createdAt,
    billed_at: createdAt,
    billing_period: input.billingPeriod ?? null,
    details: {
      totals: {
        subtotal: String(subtotal),
        discount: String(discount),
        tax: String(tax),
        total: String(total),
        grand_total: String(total),
        grand_total_tax: String(tax),
        credit: "0",
        credit_to_balance: "0",
        balance: String(total),
        fee: "0",
        earnings: String(subtotal - discount),
        currency_code: currency,
      },
      adjusted_totals: {
        subtotal: String(subtotal),
        tax: String(tax),
        total: String(total),
        grand_total: String(total),
        fee: "0",
        earnings: String(subtotal - discount),
        currency_code: currency,
      },
      line_items: lineItems,
    },
  };
}

/** An adjustment as in the documented `adjustment.created` / `adjustment.updated` payloads. */
export function paddleAdjustmentFixture(input: {
  id: string;
  action: string;
  status: string;
  transactionId: string;
  customerId?: string;
  subscriptionId?: string | null;
  currencyCode?: string;
  subtotal: number;
  tax?: number;
  reason?: string;
  type?: "full" | "partial";
  createdAt?: Date;
}) {
  const tax = input.tax ?? 0;
  const total = input.subtotal + tax;
  const currency = input.currencyCode ?? "USD";
  const createdAt = (input.createdAt ?? new Date("2026-06-10T08:00:00.000Z")).toISOString();
  return {
    id: input.id,
    action: input.action,
    type: input.type ?? "partial",
    transaction_id: input.transactionId,
    subscription_id: input.subscriptionId ?? null,
    customer_id: input.customerId ?? "ctm_fixture",
    reason: input.reason ?? "requested_by_customer",
    credit_applied_to_balance: null,
    currency_code: currency,
    status: input.status,
    items: [],
    totals: {
      subtotal: String(input.subtotal),
      tax: String(tax),
      total: String(total),
      fee: "0",
      earnings: String(input.subtotal),
      retained_fee: "0",
      currency_code: currency,
    },
    payout_totals: null,
    tax_rates_used: null,
    created_at: createdAt,
    updated_at: createdAt,
  };
}

export type PaddleSubscriptionFixtureInput = {
  id: string;
  customerId: string;
  status: string;
  startedAt?: Date;
  canceledAt?: Date | null;
  items?: readonly { productId?: string; priceId?: string; status?: string }[];
  customData?: Record<string, unknown> | null;
  currentPeriodEndsAt?: Date | null;
  scheduledChange?: { action: string; effective_at: string; resume_at?: string | null } | null;
};

export function paddleSubscriptionFixture(
  input: PaddleSubscriptionFixtureInput,
): PaddleSubscription {
  const createdAt = (input.startedAt ?? new Date("2026-06-10T08:00:00.000Z")).toISOString();
  return {
    id: input.id,
    status: input.status,
    customer_id: input.customerId,
    currency_code: "USD",
    created_at: createdAt,
    updated_at: createdAt,
    started_at: createdAt,
    first_billed_at: createdAt,
    canceled_at: input.canceledAt ? input.canceledAt.toISOString() : null,
    paused_at: null,
    next_billed_at: null,
    custom_data: input.customData ?? null,
    scheduled_change: input.scheduledChange ?? null,
    current_billing_period: input.currentPeriodEndsAt
      ? { starts_at: createdAt, ends_at: input.currentPeriodEndsAt.toISOString() }
      : null,
    items: (input.items ?? [{ productId: "pro_fixture_a", priceId: "pri_fixture_a_month" }]).map(
      (item) => ({
        status: item.status ?? "active",
        quantity: 1,
        recurring: true,
        price: {
          id: item.priceId ?? "pri_fixture_a_month",
          product_id: item.productId ?? "pro_fixture_a",
          status: "active",
          billing_cycle: { interval: "month", frequency: 1 },
          unit_price: { amount: "2000", currency_code: "USD" },
        },
        product: {
          id: item.productId ?? "pro_fixture_a",
          name: "Fixture Pro",
        },
      }),
    ),
  };
}

export type FakePaddleRequest = {
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
};

export type FakePaddleApiOptions = {
  expectedApiKey?: string | null;
  products?: PaddleProduct[];
  customers?: Record<string, { email: string; custom_data?: Record<string, unknown> | null }>;
  subscriptions?: Record<string, PaddleSubscription>;
};

export type FakePaddleApi = {
  fetch: typeof fetch;
  requests: FakePaddleRequest[];
  products: PaddleProduct[];
  discounts: PaddleDiscount[];
  endpoints: PaddleNotificationSetting[];
  customers: Record<string, { email: string; custom_data?: Record<string, unknown> | null }>;
  subscriptions: Record<string, PaddleSubscription>;
  failures: { notificationSettings?: "fail" };
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const apiError = (status: number, code: string, detail: string) =>
  json(status, {
    error: {
      type: "request_error",
      code,
      detail,
      documentation_url: `https://developer.paddle.com/errors/${code}`,
    },
    meta: { request_id: "req_fixture" },
  });

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

function eventNames(value: unknown): { name: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") return [{ name: entry }];
    const name = Reflect.get(recordOf(entry), "name");
    return typeof name === "string" ? [{ name }] : [];
  });
}

let endpointSecretSequence = 0;

/** A hand-written Paddle API fake: auth checks, products, discounts, notification settings. */
export function createFakePaddleApi(options: FakePaddleApiOptions = {}): FakePaddleApi {
  const expectedApiKey =
    options.expectedApiKey === undefined ? PADDLE_TEST_API_KEY : options.expectedApiKey;
  const requests: FakePaddleRequest[] = [];
  const products: PaddleProduct[] = options.products ?? [
    {
      id: "pro_fixture_a",
      name: "Fixture Pro",
      status: "active",
      prices: [
        {
          id: "pri_fixture_a_month",
          product_id: "pro_fixture_a",
          name: "Monthly",
          status: "active",
          billing_cycle: { interval: "month", frequency: 1 },
          unit_price: { amount: "2000", currency_code: "USD" },
        },
      ],
    },
    {
      id: "pro_fixture_b",
      name: "Fixture Studio",
      status: "active",
      prices: [
        {
          id: "pri_fixture_b_year",
          product_id: "pro_fixture_b",
          name: "Yearly",
          status: "active",
          billing_cycle: { interval: "year", frequency: 1 },
          unit_price: { amount: "20000", currency_code: "USD" },
        },
      ],
    },
  ];
  const discounts: PaddleDiscount[] = [];
  const endpoints: PaddleNotificationSetting[] = [];
  const customers: FakePaddleApi["customers"] = { ...options.customers };
  const subscriptions: FakePaddleApi["subscriptions"] = { ...options.subscriptions };
  const failures: FakePaddleApi["failures"] = {};
  let discountSequence = 0;

  const findDiscount = (id: string) => discounts.find((discount) => discount.id === id);

  const fakeFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const rawBody =
      method === "GET" || method === "HEAD" || method === "DELETE" ? "" : await request.text();
    let body: unknown = null;
    if (rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return apiError(400, "invalid_json", "Request body is not valid JSON");
      }
    }
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    requests.push({
      method,
      url: request.url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      headers,
      body,
    });

    if (!url.hostname.endsWith("paddle.com")) {
      return apiError(404, "not_found", `Unexpected host ${url.hostname}`);
    }
    const authorization = headers.authorization ?? "";
    if (
      !authorization.startsWith("Bearer ") ||
      (expectedApiKey
        ? authorization !== `Bearer ${expectedApiKey}`
        : !authorization.slice("Bearer ".length).startsWith("pdl_"))
    ) {
      return apiError(403, "invalid_token", "Invalid or revoked API key.");
    }

    const path = url.pathname;
    if (method === "GET" && path === "/event-types") {
      return json(200, {
        data: [
          {
            name: "transaction.completed",
            description: "Occurs when a transaction is completed.",
            group: "Transaction",
            available_versions: [1],
          },
        ],
        meta: { request_id: "req_fixture" },
      });
    }

    if (method === "GET" && path === "/products") {
      return json(200, {
        data: products,
        meta: {
          request_id: "req_fixture",
          pagination: { per_page: 200, next: "", has_more: false },
        },
      });
    }

    const customerMatch = /^\/customers\/([^/]+)$/.exec(path);
    if (method === "GET" && customerMatch?.[1]) {
      const customer = customers[decodeURIComponent(customerMatch[1])];
      if (!customer) return apiError(404, "not_found", "Customer not found");
      return json(200, {
        data: {
          id: decodeURIComponent(customerMatch[1]),
          email: customer.email,
          custom_data: customer.custom_data ?? null,
          status: "active",
        },
        meta: { request_id: "req_fixture" },
      });
    }

    const subscriptionMatch = /^\/subscriptions\/([^/]+)$/.exec(path);
    if (method === "GET" && subscriptionMatch?.[1]) {
      const subscription = subscriptions[decodeURIComponent(subscriptionMatch[1])];
      if (!subscription) return apiError(404, "not_found", "Subscription not found");
      return json(200, { data: subscription, meta: { request_id: "req_fixture" } });
    }

    if (method === "GET" && path === "/discounts") {
      const wantedCode = url.searchParams.get("code")?.toLowerCase() ?? null;
      const statuses = (url.searchParams.get("status") ?? "active")
        .split(",")
        .map((status) => status.trim());
      const data = discounts.filter(
        (discount) =>
          statuses.includes(discount.status) &&
          (!wantedCode || discount.code?.toLowerCase() === wantedCode),
      );
      return json(200, {
        data,
        meta: {
          request_id: "req_fixture",
          pagination: { per_page: 200, next: "", has_more: false },
        },
      });
    }

    if (method === "POST" && path === "/discounts") {
      const record = recordOf(body);
      const code = typeof record.code === "string" ? record.code : null;
      if (
        code &&
        discounts.some((discount) => discount.code?.toLowerCase() === code.toLowerCase())
      ) {
        return apiError(
          409,
          "discount_code_conflict",
          `Discount code conflicts with discount ID ${discounts[0]?.id ?? "dsc_existing"}.`,
        );
      }
      discountSequence += 1;
      const created: PaddleDiscount = {
        id: `dsc_${String(discountSequence).padStart(26, "0")}`,
        status: "active",
        description: typeof record.description === "string" ? record.description : "Fixture",
        enabled_for_checkout: record.enabled_for_checkout !== false,
        code,
        type: typeof record.type === "string" ? record.type : "percentage",
        mode: "standard",
        amount: typeof record.amount === "string" ? record.amount : "10",
        currency_code: typeof record.currency_code === "string" ? record.currency_code : null,
        recur: record.recur === true,
        maximum_recurring_intervals:
          typeof record.maximum_recurring_intervals === "number"
            ? record.maximum_recurring_intervals
            : null,
        usage_limit: null,
        restrict_to: Array.isArray(record.restrict_to)
          ? record.restrict_to.filter((entry): entry is string => typeof entry === "string")
          : null,
        expires_at: null,
        times_used: 0,
        custom_data:
          typeof record.custom_data === "object" && record.custom_data !== null
            ? recordOf(record.custom_data)
            : null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      discounts.push(created);
      return json(201, { data: created, meta: { request_id: "req_fixture" } });
    }

    const discountMatch = /^\/discounts\/([^/]+)$/.exec(path);
    if (discountMatch?.[1]) {
      const discount = findDiscount(decodeURIComponent(discountMatch[1]));
      if (!discount) return apiError(404, "not_found", "Discount not found");
      if (method === "GET") {
        return json(200, { data: discount, meta: { request_id: "req_fixture" } });
      }
      if (method === "PATCH") {
        const record = recordOf(body);
        if (record.status === "active" || record.status === "archived") {
          discount.status = record.status;
        }
        if (typeof record.description === "string") discount.description = record.description;
        if (typeof record.amount === "string") discount.amount = record.amount;
        if (typeof record.code === "string" || record.code === null) discount.code = record.code;
        if (typeof record.enabled_for_checkout === "boolean") {
          discount.enabled_for_checkout = record.enabled_for_checkout;
        }
        if (typeof record.recur === "boolean") discount.recur = record.recur;
        if (
          typeof record.maximum_recurring_intervals === "number" ||
          record.maximum_recurring_intervals === null
        ) {
          discount.maximum_recurring_intervals = record.maximum_recurring_intervals;
        }
        if (Array.isArray(record.restrict_to) || record.restrict_to === null) {
          discount.restrict_to = Array.isArray(record.restrict_to)
            ? record.restrict_to.filter((entry): entry is string => typeof entry === "string")
            : null;
        }
        discount.updated_at = new Date().toISOString();
        return json(200, { data: discount, meta: { request_id: "req_fixture" } });
      }
    }

    if (method === "GET" && path === "/notification-settings") {
      return json(200, {
        data: endpoints,
        meta: {
          request_id: "req_fixture",
          pagination: { per_page: 200, next: "", has_more: false },
        },
      });
    }

    if (method === "POST" && path === "/notification-settings") {
      if (failures.notificationSettings === "fail") {
        return apiError(500, "internal_error", "Paddle had an internal error");
      }
      const record = recordOf(body);
      const destination = typeof record.destination === "string" ? record.destination : "";
      if (
        endpoints.some(
          (endpoint) => endpoint.type === "url" && endpoint.destination === destination,
        )
      ) {
        return apiError(
          409,
          "notification_setting_cannot_be_duplicate",
          "Each notification setting must have a unique destination.",
        );
      }
      endpointSecretSequence += 1;
      const id = `ntfset_${String(endpointSecretSequence).padStart(26, "0")}`;
      const created: PaddleNotificationSetting = {
        id,
        description: typeof record.description === "string" ? record.description : "Paddle webhook",
        type: "url",
        destination,
        active: true,
        traffic_source:
          typeof record.traffic_source === "string" ? record.traffic_source : "platform",
        subscribed_events: eventNames(record.subscribed_events),
        endpoint_secret_key: `pdl_ntfset_${String(endpointSecretSequence).padStart(26, "0")}_${"s".repeat(32)}`,
      };
      endpoints.push(created);
      return json(201, { data: created, meta: { request_id: "req_fixture" } });
    }

    const endpointMatch = /^\/notification-settings\/([^/]+)$/.exec(path);
    if (endpointMatch?.[1]) {
      const index = endpoints.findIndex(
        (endpoint) => endpoint.id === decodeURIComponent(endpointMatch[1]!),
      );
      const endpoint = index >= 0 ? endpoints[index] : undefined;
      if (!endpoint) return apiError(404, "not_found", "Notification setting not found");
      if (method === "GET") {
        return json(200, { data: endpoint, meta: { request_id: "req_fixture" } });
      }
      if (method === "PATCH") {
        const record = recordOf(body);
        const updated: PaddleNotificationSetting = {
          ...endpoint,
          ...(typeof record.description === "string" ? { description: record.description } : {}),
          ...(typeof record.destination === "string" ? { destination: record.destination } : {}),
          ...(typeof record.active === "boolean" ? { active: record.active } : {}),
          ...(Array.isArray(record.subscribed_events)
            ? { subscribed_events: eventNames(record.subscribed_events) }
            : {}),
        };
        endpoints[index] = updated;
        return json(200, { data: updated, meta: { request_id: "req_fixture" } });
      }
      if (method === "DELETE") {
        endpoints.splice(index, 1);
        return new Response(null, { status: 204 });
      }
    }

    return apiError(404, "not_found", `${method} ${path} is not handled by the fake Paddle API`);
  };

  return {
    fetch: fakeFetch,
    requests,
    products,
    discounts,
    endpoints,
    customers,
    subscriptions,
    failures,
  };
}
