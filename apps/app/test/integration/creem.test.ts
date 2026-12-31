import { CLICK_ENV } from "../helpers/clicks";
import { CREEM_REQUIRED_EVENTS, computeCreemSignature } from "@betterrewards/creem";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { creemCredentials } from "~/server/billing/providers/creem/config";
import {
  createCreemClient,
  CreemApiError,
  type CreemDiscountRecord,
  type CreemWebhookEndpoint,
} from "~/server/billing/providers/creem/client";
import { creemConnector } from "~/server/billing/providers/creem/connector";
import { saveCreemConfig } from "~/server/billing/providers/creem/setup";
import { decodeCouponTemplate } from "~/server/billing/web/coupons";
import type { ProgramInput } from "~/server/services/programs";
import type { Database } from "~/server/db/index";
import {
  billingEvents,
  billingProviderConfigs,
  commissionEntries,
  commissionEntryItems,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  webPrices,
  webProducts,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { installCheckClickId } from "~/server/services/install";
import { approveDueEntries } from "~/server/services/ledger";
import { mapPromotionCode, syncPromotionCode } from "~/server/services/partners";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { at, NOW } from "../helpers/clock";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf } from "../helpers/ledger";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { postWebBillingWebhook, type WebhookSigner } from "../helpers/web-billing";
import {
  CREEM_TEST_WEBHOOK_SECRET,
  creemCheckoutCompleted,
  creemDispute,
  creemEvent,
  creemRefund,
  creemSubscription,
} from "../fixtures/creem";
import type { CreemEnv } from "~/server/billing/providers/creem/env";

const AUTH_SECRET = "c".repeat(32);
const JOBS: JobSender = { send: async () => "job" };
const ENV: CreemEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  CREEM_API_KEY: undefined,
  CREEM_WEBHOOK_SECRET: undefined,
};
const DAY = 24 * 60 * 60 * 1000;
const VALID_API_KEY = "creem_test_fixture_key";

const creemSigner: WebhookSigner = ({ body, secret }) => ({
  "creem-signature": computeCreemSignature(body, secret),
});

function nextUtcMonth(date: Date, months: number): Date {
  const copy = new Date(date);
  copy.setUTCMonth(copy.getUTCMonth() + months);
  return copy;
}

function partialRefundEvent(refundId: string, eventId: string, offsetMs: number) {
  return creemEvent(
    "refund.created",
    creemRefund({
      refundId,
      transactionId: "tran_partial",
      amountPaid: 1210,
      taxAmount: 210,
      refundAmount: 242,
    }),
    at(NOW, offsetMs),
    eventId,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export type FakeCreemApi = {
  fetchMock: typeof fetch;
  calls: { method: string; path: string; body: unknown; apiKey: string | null }[];
  endpoints: Map<string, CreemWebhookEndpoint>;
  secrets: Map<string, string>;
  discounts: Map<string, CreemDiscountRecord>;
  patches: unknown[];
};

export function fakeCreemApi(
  options: {
    createWebhookStatus?: number;
    existingEndpoints?: CreemWebhookEndpoint[];
    existingDiscounts?: CreemDiscountRecord[];
    failEndpointCalls?: boolean;
    /** The key this API accepts, and the environment it belongs to. */
    apiKey?: string;
    host?: string;
  } = {},
): FakeCreemApi {
  let counter = 0;
  const calls: FakeCreemApi["calls"] = [];
  const endpoints = new Map<string, CreemWebhookEndpoint>();
  const secrets = new Map<string, string>();
  const discounts = new Map<string, CreemDiscountRecord>();
  const patches: unknown[] = [];
  for (const endpoint of options.existingEndpoints ?? []) endpoints.set(endpoint.id, endpoint);
  for (const discount of options.existingDiscounts ?? []) discounts.set(discount.id, discount);
  const products = [
    {
      id: "prod_creem_1",
      name: "Creem Pro",
      description: "Pro subscription",
      price: 1000,
      currency: "USD",
      billing_type: "recurring",
      billing_period: "every-month",
      recurring_interval: "month",
      recurring_interval_count: 1,
      status: "active",
      mode: "test",
    },
  ];
  const prices = [
    {
      id: "pprice_creem_1",
      price: 1000,
      currency: "USD",
      billing_type: "recurring",
      billing_period: "every-month",
      recurring_interval: "month",
      recurring_interval_count: 1,
      current: true,
    },
  ];

  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const method = (
      init?.method ?? (typeof input === "object" && !(input instanceof URL) ? input.method : "GET")
    ).toUpperCase();
    const headers = new Headers(init?.headers);
    const apiKey = headers.get("x-api-key");
    const rawBody = init?.body;
    const body: unknown =
      typeof rawBody === "string" && rawBody.length > 0 ? JSON.parse(rawBody) : null;
    calls.push({ method, path: `${url.pathname}${url.search}`, body, apiKey });
    if (
      apiKey !== (options.apiKey ?? VALID_API_KEY) ||
      url.host !== (options.host ?? "test-api.creem.io")
    ) {
      return jsonResponse(
        { trace_id: "trace_1", status: 401, error: "Unauthorized", message: ["Invalid API Key"] },
        401,
      );
    }
    if (options.failEndpointCalls && url.pathname.startsWith("/v1/webhooks")) {
      return jsonResponse({ status: 403, error: "Forbidden", message: ["Missing scope"] }, 403);
    }
    if (method === "GET" && url.pathname === "/v1/products/search") {
      return jsonResponse({
        items: products,
        pagination: { total_records: 1, total_pages: 1, current_page: 1, next_page: null },
      });
    }
    if (method === "GET" && /^\/v1\/products\/[^/]+\/prices$/.test(url.pathname)) {
      return jsonResponse({ items: prices, subscriptions_without_price_version: { total: 0 } });
    }
    if (method === "GET" && url.pathname === "/v1/webhooks") {
      return jsonResponse({
        items: [...endpoints.values()],
        pagination: {
          total_records: endpoints.size,
          total_pages: 1,
          current_page: 1,
          next_page: null,
        },
      });
    }
    if (method === "POST" && url.pathname === "/v1/webhooks") {
      if (options.createWebhookStatus && options.createWebhookStatus !== 200) {
        return jsonResponse(
          { status: options.createWebhookStatus, error: "Forbidden", message: ["Missing scope"] },
          options.createWebhookStatus,
        );
      }
      counter += 1;
      const id = `wh_created_${counter}`;
      const secret = `whsec_created_${counter}`;
      const endpoint: CreemWebhookEndpoint = {
        id,
        url: (body as { url?: string })?.url ?? "",
        status: "enabled",
        events: (body as { events?: string[] })?.events ?? [],
        name: "betterrewards",
      };
      endpoints.set(id, endpoint);
      secrets.set(id, secret);
      return jsonResponse({ ...endpoint, secret });
    }
    const secretMatch = /^\/v1\/webhooks\/([^/]+)\/secret$/.exec(url.pathname);
    if (method === "GET" && secretMatch) {
      const id = decodeURIComponent(secretMatch[1]!);
      return jsonResponse({ secret: secrets.get(id) ?? "whsec_existing_secret" });
    }
    const webhookMatch = /^\/v1\/webhooks\/([^/]+)$/.exec(url.pathname);
    if (method === "PATCH" && webhookMatch) {
      const id = decodeURIComponent(webhookMatch[1]!);
      const existing = endpoints.get(id);
      if (!existing) return jsonResponse({ status: 404, error: "Not Found" }, 404);
      const patch = body as Partial<CreemWebhookEndpoint>;
      patches.push(patch);
      const updated = { ...existing, ...patch };
      endpoints.set(id, updated);
      return jsonResponse(updated);
    }
    if (method === "DELETE" && webhookMatch) {
      const id = decodeURIComponent(webhookMatch[1]!);
      const existing = endpoints.get(id);
      endpoints.delete(id);
      return jsonResponse(existing ?? { id });
    }
    if (method === "GET" && url.pathname === "/v1/customers") {
      const customerId = url.searchParams.get("customer_id");
      if (customerId === "cust_lookup") {
        return jsonResponse({ id: customerId, email: "looked-up@example.com" });
      }
      return jsonResponse({ status: 404, error: "Not Found" }, 404);
    }
    if (method === "POST" && url.pathname === "/v1/discounts") {
      counter += 1;
      const payload = body as Record<string, unknown>;
      const discount: CreemDiscountRecord = {
        id: `dis_new_${counter}`,
        status: "active",
        name: typeof payload.name === "string" ? payload.name : "",
        code: (typeof payload.code === "string" ? payload.code : "").toUpperCase(),
        type: "percentage",
        percentage: typeof payload.percentage === "number" ? payload.percentage : 0,
        amount: typeof payload.percentage === "number" ? payload.percentage : 0,
        duration:
          payload.duration === "forever" || payload.duration === "repeating"
            ? payload.duration
            : "once",
        duration_in_months:
          typeof payload.duration_in_months === "number" ? payload.duration_in_months : null,
        applies_to_products: Array.isArray(payload.applies_to_products)
          ? payload.applies_to_products.filter((part): part is string => typeof part === "string")
          : [],
      };
      discounts.set(discount.id, discount);
      return jsonResponse({ ...discount, write_result: { result: "created" } });
    }
    if (method === "GET" && url.pathname === "/v1/discounts") {
      const id = url.searchParams.get("discount_id");
      const code = url.searchParams.get("discount_code");
      const found = id
        ? discounts.get(id)
        : [...discounts.values()].find(
            (discount) => discount.code.toLowerCase() === (code ?? "").toLowerCase(),
          );
      return found
        ? jsonResponse(found)
        : jsonResponse({ status: 404, error: "Not Found", message: ["Discount not found"] }, 404);
    }
    const discountMatch = /^\/v1\/discounts\/([^/]+)(\/delete)?$/.exec(url.pathname);
    if (discountMatch && method === "PATCH" && !discountMatch[2]) {
      const id = decodeURIComponent(discountMatch[1]!);
      const existing = discounts.get(id);
      if (!existing) return jsonResponse({ status: 404, error: "Not Found" }, 404);
      const patch = body as Record<string, unknown>;
      const updated: CreemDiscountRecord = {
        ...existing,
        ...(typeof patch.name === "string" ? { name: patch.name } : {}),
        ...(typeof patch.percentage === "number"
          ? { percentage: patch.percentage, amount: patch.percentage }
          : {}),
        ...(typeof patch.duration === "string"
          ? { duration: patch.duration as CreemDiscountRecord["duration"] }
          : {}),
        ...(typeof patch.duration_in_months === "number"
          ? { duration_in_months: patch.duration_in_months }
          : {}),
        ...(Array.isArray(patch.applies_to_products)
          ? { applies_to_products: patch.applies_to_products.map(String) }
          : {}),
      };
      discounts.set(id, updated);
      return jsonResponse({ ...updated, write_result: { result: "updated" } });
    }
    if (discountMatch && method === "DELETE" && discountMatch[2]) {
      const id = decodeURIComponent(discountMatch[1]!);
      const existing = discounts.get(id);
      if (!existing) return jsonResponse({ status: 404, error: "Not Found" }, 404);
      const deleted = { ...existing, status: "deleted" };
      discounts.set(id, deleted);
      return jsonResponse(deleted);
    }
    return jsonResponse({ status: 404, error: "Not Found" }, 404);
  }) as typeof fetch;

  return { fetchMock, calls, endpoints, secrets, discounts, patches };
}

describe("Creem billing end-to-end", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let seq = 0;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  afterAll(async () => {
    await drop?.();
  });

  async function configure(secret = CREEM_TEST_WEBHOOK_SECRET) {
    await creemCredentials.save(db, ENV, {
      webhookSecret: secret,
      mode: "sandbox",
      actorUserId: "usr_owner",
    });
  }

  async function scenario(
    overrides: Parameters<typeof createProgramForTest>[1] = {},
    options: {
      partnerOverrides?: Parameters<typeof createPartnerForTest>[2];
      clickAt?: Date;
      noClick?: boolean;
      codeSuffix?: string;
    } = {},
  ) {
    seq += 1;
    const suffix = options.codeSuffix ?? `cr${seq}`;
    const programId = await createProgramForTest(db, {
      name: `Creem Program ${suffix}`,
      destinationUrl: "https://saas.example.com/",
      webProductIds: ["prod_pro"],
      ...overrides,
    });
    const partnerId = await createPartnerForTest(db, programId, {
      name: `Creem Partner ${suffix}`,
      email: `creem-${suffix}@example.com`,
      ...options.partnerOverrides,
    });
    const [row] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const clickCode = row?.code ?? "";
    let clickId: string | null = null;
    if (!options.noClick) {
      const active = await findActiveCode(db, clickCode, options.clickAt ?? NOW);
      if (!active) throw new Error(`no active code ${clickCode}`);
      clickId = await recordClick(
        { db, env: CLICK_ENV },
        {
          code: active,
          source: "snippet",
          landingUrl: `https://saas.example.com/?via=${clickCode}`,
          userAgent: "Mozilla/5.0",
          occurredAt: options.clickAt ?? NOW,
        },
      );
    }
    return { programId, partnerId, clickId, code: clickCode };
  }

  async function deliver(
    event: unknown,
    input: {
      secret?: string;
      signer?: WebhookSigner;
      headers?: Record<string, string>;
      body?: string | Record<string, unknown>;
      webhookId?: string;
    } = {},
  ) {
    return postWebBillingWebhook({
      provider: "creem",
      body: (input.body ?? event) as Record<string, unknown>,
      ...(input.signer ? { signer: input.signer } : {}),
      ...(input.secret !== undefined ? { secret: input.secret } : {}),
      db,
      env: ENV,
      jobs: JOBS,
      ...(input.headers ? { headers: input.headers } : {}),
      ...(input.webhookId ? { webhookId: input.webhookId } : {}),
    });
  }

  async function deliverSigned(
    event: unknown,
    input: { secret?: string; webhookId?: string } = {},
  ) {
    return deliver(event, {
      secret: input.secret ?? CREEM_TEST_WEBHOOK_SECRET,
      signer: creemSigner,
      ...(input.webhookId ? { webhookId: input.webhookId } : {}),
    });
  }

  async function ledgerLines(partnerId: string): Promise<string[]> {
    const rows = await ledgerOf(db, { partnerId });
    return rows.map(
      (row) =>
        `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`,
    );
  }

  function paymentEvent(
    partner: { clickId: string | null },
    input: {
      eventId?: string;
      customerId?: string;
      email?: string | null;
      productId?: string;
      transactionId?: string;
      amountPaid?: number;
      taxAmount?: number;
      currency?: string;
      discountAmount?: number;
      discount?: { id: string; discountCode?: string } | null;
      metadata?: Record<string, unknown> | null;
      at?: Date;
      mode?: string;
    } = {},
  ) {
    const event = creemCheckoutCompleted({
      customerId: input.customerId ?? `cust_${seq}_${Math.random().toString(36).slice(2)}`,
      email: input.email === undefined ? "buyer@example.com" : input.email,
      productId: input.productId ?? "prod_pro",
      amountPaid: input.amountPaid ?? 1210,
      taxAmount: input.taxAmount ?? 210,
      currency: input.currency,
      discountAmount: input.discountAmount,
      transactionId: input.transactionId,
      metadata:
        input.metadata === undefined
          ? partner.clickId
            ? { betterrewards_referral: partner.clickId }
            : null
          : input.metadata,
      discount: input.discount,
      mode: input.mode,
    });
    return creemEvent("checkout.completed", event, input.at ?? NOW, input.eventId);
  }

  it("1. attributes a one-time payment from checkout metadata and earns on the pre-tax amount", async () => {
    await configure();
    const partner = await scenario();
    const event = paymentEvent(partner, {
      transactionId: "tran_one_time_1",
      customerId: "cust_one_time_1",
    });
    const response = await deliverSigned(event);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      received: true,
      duplicate: false,
      outcomes: [{ result: "earned", amount: 200, currency: "usd" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual(["earning 200 pending"]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "creem:cust_one_time_1"));
    expect(referral).toMatchObject({ partnerId: partner.partnerId, clickId: partner.clickId });
  });

  it("2. attributes a subscription's first payment, ignores its checkout.completed, and renewals keep earning without a click", async () => {
    await configure();
    const partner = await scenario();
    const customerId = "cust_sub_1";
    const start = NOW;
    const recurringCheckout = creemEvent(
      "checkout.completed",
      creemCheckoutCompleted({
        customerId,
        email: "buyer@example.com",
        productId: "prod_pro",
        amountPaid: 1210,
        taxAmount: 210,
        transactionId: "tran_sub_1",
        subscriptionId: "sub_1",
        metadata: { betterrewards_referral: partner.clickId },
      }),
      start,
      "evt_sub_checkout_1",
    );
    const first = await deliverSigned(recurringCheckout);
    expect(await first.json()).toMatchObject({
      outcomes: [{ result: "ignored", reason: "subscription_handled_by_subscription_paid" }],
    });

    const paid = (txId: string, atTime: Date, metadata: Record<string, unknown> | null) =>
      creemEvent(
        "subscription.paid",
        creemSubscription({
          subscriptionId: "sub_1",
          customerId,
          email: "buyer@example.com",
          productId: "prod_pro",
          createdAt: start,
          periodEnd: at(start, 30 * DAY),
          metadata,
          lastTransaction: {
            id: txId,
            amountPaid: 1210,
            taxAmount: 210,
            createdAt: atTime,
          },
        }),
        atTime,
        `evt_${txId}`,
      );

    const firstPaid = await deliverSigned(
      paid("tran_sub_1", at(start, 60_000), { betterrewards_referral: partner.clickId }),
    );
    expect(await firstPaid.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200, decision: "new_click" }],
    });
    // A renewal's subscription metadata may be absent; the existing referral keeps earning.
    const renewal = await deliverSigned(paid("tran_sub_2", at(start, 31 * DAY), null));
    expect(await renewal.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200, decision: "existing" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([
      "earning 200 pending",
      "earning 200 pending",
    ]);
    expect(await db.$count(commissionEntries)).toBe(2);
  });

  it("3. attributes by promotion code and lets the code beat a different click", async () => {
    await configure();
    const clickPartner = await scenario();
    const codePartner = await scenario(
      {},
      { partnerOverrides: { name: "Code Partner", email: "code-partner@example.com" } },
    );
    await db.insert(promotionCodes).values({
      id: "prc_code_partner",
      partnerId: codePartner.partnerId,
      programId: codePartner.programId,
      code: "SAVECODE",
      externalId: "dis_partner_code",
      couponId: "brc1_template",
      origin: "mapped",
      active: true,
    });
    const event = creemEvent(
      "checkout.completed",
      creemCheckoutCompleted({
        customerId: "cust_code_1",
        email: "buyer@example.com",
        productId: "prod_pro",
        amountPaid: 968,
        taxAmount: 168,
        discountAmount: 200,
        transactionId: "tran_code_1",
        metadata: { betterrewards_referral: clickPartner.clickId },
        discount: { id: "dis_partner_code", discountCode: "SAVECODE" },
      }),
      NOW,
      "evt_code_1",
    );
    const response = await deliverSigned(event);
    expect(await response.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 160, decision: "new_promotion_code" }],
    });
    expect(await ledgerLines(codePartner.partnerId)).toEqual(["earning 160 pending"]);
    expect(await ledgerLines(clickPartner.partnerId)).toEqual([]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "creem:cust_code_1"));
    expect(referral).toMatchObject({
      partnerId: codePartner.partnerId,
      source: "promotion_code",
    });
  });

  it("4. refuses a self-referral by the partner's own email", async () => {
    await configure();
    const partner = await scenario(
      {},
      { partnerOverrides: { name: "Self Buyer", email: "self-buyer@example.com" } },
    );
    const event = paymentEvent(partner, {
      transactionId: "tran_self_1",
      customerId: "cust_self_1",
      email: "Self-Buyer@Example.com",
    });
    const response = await deliverSigned(event);
    expect(await response.json()).toMatchObject({
      outcomes: [{ result: "unattributed", reason: "self_referral" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([]);
  });

  it("5. applies first-payment-only, fixed-month and lifetime commission durations on renewals", async () => {
    await configure();
    const base = new Date();
    const clickAt = new Date(base.getTime() - 60_000);
    async function run(duration: ProgramInput["duration"], label: string, months: number[]) {
      const partner = await scenario({ duration }, { clickAt, codeSuffix: label });
      const start = new Date(base.getTime() + 60_000);
      const paidAt = (offsetMonths: number, index: number) =>
        creemEvent(
          "subscription.paid",
          creemSubscription({
            subscriptionId: `sub_${label}`,
            customerId: `cust_${label}`,
            email: `buyer-${label}@example.com`,
            productId: "prod_pro",
            createdAt: start,
            metadata: { betterrewards_referral: partner.clickId },
            lastTransaction: {
              id: `tran_${label}_${index}`,
              amountPaid: 1210,
              taxAmount: 210,
            },
          }),
          nextUtcMonth(start, offsetMonths),
          `evt_${label}_${index}`,
        );
      const outcomes: unknown[] = [];
      for (const [index, month] of [0, ...months].entries()) {
        const response = await deliverSigned(paidAt(month, index));
        const json = (await response.json()) as { outcomes: unknown[] };
        outcomes.push(json.outcomes[0]);
      }
      return { partner, outcomes };
    }

    const firstOnly = await run({ kind: "first_payment" }, "firstonly", [1, 2]);
    expect(firstOnly.outcomes[0]).toMatchObject({ result: "earned", amount: 200 });
    expect(firstOnly.outcomes[1]).toMatchObject({
      result: "skipped",
      reason: "first_payment_only",
    });
    expect(firstOnly.outcomes[2]).toMatchObject({
      result: "skipped",
      reason: "first_payment_only",
    });
    expect(await ledgerLines(firstOnly.partner.partnerId)).toEqual(["earning 200 pending"]);

    const twoMonths = await run({ kind: "fixed_months", months: 2 }, "twomonths", [1, 3]);
    expect(twoMonths.outcomes[0]).toMatchObject({ result: "earned" });
    expect(twoMonths.outcomes[1]).toMatchObject({ result: "earned" });
    expect(twoMonths.outcomes[2]).toMatchObject({
      result: "skipped",
      reason: "fixed_duration_elapsed",
    });
    expect(await ledgerLines(twoMonths.partner.partnerId)).toEqual([
      "earning 200 pending",
      "earning 200 pending",
    ]);

    const lifetime = await run({ kind: "lifetime" }, "lifetime", [1, 3]);
    expect(
      lifetime.outcomes.every((outcome) => (outcome as { result: string }).result === "earned"),
    ).toBe(true);
    expect(await ledgerLines(lifetime.partner.partnerId)).toEqual([
      "earning 200 pending",
      "earning 200 pending",
      "earning 200 pending",
    ]);
  });

  it("6. locks the referral on a free trial's $0 event without earning; the first paid payment earns", async () => {
    await configure();
    const partner = await scenario({ duration: { kind: "first_payment" } });
    const start = NOW;
    const trial = creemEvent(
      "subscription.trialing",
      creemSubscription({
        subscriptionId: "sub_trial_1",
        customerId: "cust_trial_1",
        email: "trial@example.com",
        productId: "prod_pro",
        status: "trialing",
        createdAt: start,
        periodEnd: at(start, 7 * DAY),
        metadata: { betterrewards_referral: partner.clickId },
      }),
      start,
      "evt_trial_1",
    );
    const trialResponse = await deliverSigned(trial);
    expect(await trialResponse.json()).toMatchObject({
      outcomes: [{ result: "skipped", reason: "nothing_paid" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "creem:cust_trial_1"));
    expect(referral).toMatchObject({ partnerId: partner.partnerId, clickId: partner.clickId });

    const paid = creemEvent(
      "subscription.paid",
      creemSubscription({
        subscriptionId: "sub_trial_1",
        customerId: "cust_trial_1",
        email: "trial@example.com",
        productId: "prod_pro",
        createdAt: start,
        periodEnd: at(start, 37 * DAY),
        metadata: { betterrewards_referral: partner.clickId },
        lastTransaction: {
          id: "tran_trial_first_paid",
          amountPaid: 1210,
          taxAmount: 210,
          createdAt: at(start, 7 * DAY),
        },
      }),
      at(start, 7 * DAY),
      "evt_trial_first_paid",
    );
    const paidResponse = await deliverSigned(paid);
    expect(await paidResponse.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200, decision: "existing" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual(["earning 200 pending"]);
  });

  it("7. keeps the referral across a product change and earns on the prorated charge actually paid", async () => {
    await configure();
    const partner = await scenario({ webProductIds: ["prod_pro", "prod_pro_plus"] });
    const start = NOW;
    const initial = creemEvent(
      "subscription.paid",
      creemSubscription({
        subscriptionId: "sub_change_1",
        customerId: "cust_change_1",
        email: "change@example.com",
        productId: "prod_pro",
        createdAt: start,
        metadata: { betterrewards_referral: partner.clickId },
        lastTransaction: { id: "tran_change_1", amountPaid: 1210, taxAmount: 210 },
      }),
      start,
      "evt_change_1",
    );
    await deliverSigned(initial);

    const update = creemEvent(
      "subscription.update",
      creemSubscription({
        subscriptionId: "sub_change_1",
        customerId: "cust_change_1",
        email: "change@example.com",
        productId: "prod_pro_plus",
        createdAt: start,
        metadata: { betterrewards_referral: partner.clickId },
      }),
      at(start, 10 * DAY),
      "evt_change_update",
    );
    const updateResponse = await deliverSigned(update);
    expect(await updateResponse.json()).toMatchObject({
      outcomes: [{ result: "product_changed" }],
    });

    const proration = creemEvent(
      "subscription.paid",
      creemSubscription({
        subscriptionId: "sub_change_1",
        customerId: "cust_change_1",
        email: "change@example.com",
        productId: "prod_pro_plus",
        createdAt: start,
        metadata: { betterrewards_referral: partner.clickId },
        lastTransaction: {
          id: "tran_change_proration",
          amountPaid: 605,
          taxAmount: 105,
          createdAt: at(start, 10 * DAY),
        },
      }),
      at(start, 10 * DAY),
      "evt_change_proration",
    );
    const prorationResponse = await deliverSigned(proration);
    expect(await prorationResponse.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 100, decision: "existing" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([
      "earning 200 pending",
      "earning 100 pending",
    ]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "creem:cust_change_1"));
    expect(referral?.partnerId).toBe(partner.partnerId);
  });

  it("8. voids a full refund before approval and leaves an approved commission unchanged (Q4)", async () => {
    await configure();
    const partner = await scenario();
    const before = await deliverSigned(
      paymentEvent(partner, { transactionId: "tran_refund_before" }),
    );
    expect(await before.json()).toMatchObject({ outcomes: [{ result: "earned", amount: 200 }] });

    const fullRefund = creemEvent(
      "refund.created",
      creemRefund({
        refundId: "ref_full_before",
        transactionId: "tran_refund_before",
        amountPaid: 1210,
        taxAmount: 210,
        refundAmount: 1210,
      }),
      at(NOW, 60_000),
      "evt_refund_before",
    );
    const refunded = await deliverSigned(fullRefund);
    expect(await refunded.json()).toMatchObject({ outcomes: [{ result: "voided" }] });
    expect(await ledgerLines(partner.partnerId)).toEqual(["earning 200 void refund"]);

    const after = await deliverSigned(
      paymentEvent(partner, {
        transactionId: "tran_refund_after",
        customerId: "cust_refund_after",
      }),
    );
    expect(await after.json()).toMatchObject({ outcomes: [{ result: "earned", amount: 200 }] });
    await approveDueEntries(db, new Date(Date.now() + 31 * DAY));
    const approved = await ledgerLines(partner.partnerId);
    expect(approved).toContain("earning 200 approved");

    const fullRefundAfter = creemEvent(
      "refund.created",
      creemRefund({
        refundId: "ref_full_after",
        transactionId: "tran_refund_after",
        amountPaid: 1210,
        taxAmount: 210,
        refundAmount: 1210,
      }),
      at(NOW, 2 * DAY),
      "evt_refund_after",
    );
    const afterResponse = await deliverSigned(fullRefundAfter);
    expect(await afterResponse.json()).toMatchObject({
      outcomes: [{ result: "skipped", reason: "frozen_after_approval" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([
      "earning 200 void refund",
      "earning 200 approved",
    ]);
  });

  it("9. reverses a partial refund's share and adds two partial refunds together", async () => {
    await configure();
    const partner = await scenario();
    await deliverSigned(paymentEvent(partner, { transactionId: "tran_partial" }));
    const first = await deliverSigned(partialRefundEvent("ref_partial_1", "evt_partial_1", 60_000));
    expect(await first.json()).toMatchObject({ outcomes: [{ result: "reversed", amount: -40 }] });
    const second = await deliverSigned(
      partialRefundEvent("ref_partial_2", "evt_partial_2", 120_000),
    );
    expect(await second.json()).toMatchObject({ outcomes: [{ result: "reversed", amount: -40 }] });
    const lines = await ledgerLines(partner.partnerId);
    expect(lines.toSorted()).toEqual(
      ["earning 200 pending", "reversal -40 pending", "reversal -40 pending"].toSorted(),
    );
  });

  it("10. applies a refund delivered before its payment once the payment arrives", async () => {
    await configure();
    const partner = await scenario();
    const early = await deliverSigned(
      creemEvent(
        "refund.created",
        creemRefund({
          refundId: "ref_early",
          transactionId: "tran_early",
          amountPaid: 1210,
          taxAmount: 210,
          refundAmount: 1210,
        }),
        at(NOW, 60_000),
        "evt_early_refund",
      ),
    );
    expect(await early.json()).toMatchObject({
      outcomes: [{ result: "skipped", reason: "no_earning_for_payment" }],
    });
    const [stored] = await db
      .select()
      .from(billingEvents)
      .where(eq(billingEvents.id, "creem:evt_early_refund"));
    expect(stored).toMatchObject({
      refundedPaymentKey: "creem:tran_early",
      refundAmountMinor: 1000,
    });

    const paid = await deliverSigned(
      paymentEvent(partner, { transactionId: "tran_early", customerId: "cust_early" }),
    );
    expect(await paid.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200, refunded: { result: "voided" } }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual(["earning 200 void refund"]);
  });

  it("11. appends a reversible reversal when a dispute opens (Creem has no won/lost event)", async () => {
    await configure();
    const partner = await scenario();
    await deliverSigned(paymentEvent(partner, { transactionId: "tran_dispute" }));
    const dispute = creemEvent(
      "dispute.created",
      creemDispute({
        disputeId: "disp_1",
        transactionId: "tran_dispute",
        amountPaid: 1210,
        taxAmount: 210,
        disputeAmount: 1210,
        currency: "USD",
      }),
      at(NOW, 60_000),
      "evt_dispute_1",
    );
    const response = await deliverSigned(dispute);
    expect(await response.json()).toMatchObject({
      outcomes: [{ result: "reversed", amount: -200 }],
    });
    const lines = await ledgerLines(partner.partnerId);
    expect(lines.toSorted()).toEqual(["earning 200 pending", "reversal -200 pending"].toSorted());
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "creem:tran_dispute"));
    expect(earning?.state).toBe("pending");
    expect(earning?.voidReason).toBeNull();

    // Creem documents no dispute decision event; an unknown dispute.closed is ignored.
    const closed = creemEvent(
      "dispute.closed",
      { id: "disp_1", object: "dispute", status: "won" },
      at(NOW, 2 * 60_000),
      "evt_dispute_closed",
    );
    const closedResponse = await deliverSigned(closed);
    expect(await closedResponse.json()).toMatchObject({
      outcomes: [{ result: "ignored", reason: "event_type_ignored" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual(lines);
  });

  it("12. ignores non-succeeded refund events (Creem has no refund-failed event)", async () => {
    await configure();
    const partner = await scenario();
    await deliverSigned(paymentEvent(partner, { transactionId: "tran_failed_refund" }));
    const failed = await deliverSigned(
      creemEvent(
        "refund.created",
        creemRefund({
          refundId: "ref_failed",
          transactionId: "tran_failed_refund",
          amountPaid: 1210,
          taxAmount: 210,
          refundAmount: 1210,
          status: "failed",
        }),
        at(NOW, 60_000),
        "evt_refund_failed_status",
      ),
    );
    expect(await failed.json()).toMatchObject({
      outcomes: [{ result: "ignored", reason: "refund_failed" }],
    });
    const unknown = await deliverSigned(
      creemEvent(
        "refund.failed",
        creemRefund({
          refundId: "ref_failed_2",
          transactionId: "tran_failed_refund",
          amountPaid: 1210,
          taxAmount: 210,
          refundAmount: 1210,
        }),
        at(NOW, 120_000),
        "evt_refund_failed_unknown",
      ),
    );
    expect(await unknown.json()).toMatchObject({
      outcomes: [{ result: "ignored", reason: "event_type_ignored" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual(["earning 200 pending"]);
  });

  it("13. ends the referral on cancellation or expiry, and a later subscription follows resubscribe rules", async () => {
    await configure();
    const partnerA = await scenario({}, { codeSuffix: "resubA" });
    const start = NOW;
    const subscriptionPayment = (
      subId: string,
      customerId: string,
      txId: string,
      metadata: Record<string, unknown> | null,
      atTime: Date,
      eventId: string,
    ) =>
      creemEvent(
        "subscription.paid",
        creemSubscription({
          subscriptionId: subId,
          customerId,
          email: "resub@example.com",
          productId: "prod_pro",
          createdAt: start,
          metadata,
          lastTransaction: { id: txId, amountPaid: 1210, taxAmount: 210, createdAt: atTime },
        }),
        atTime,
        eventId,
      );
    await deliverSigned(
      subscriptionPayment(
        "sub_resub_1",
        "cust_resub_1",
        "tran_resub_1",
        { betterrewards_referral: partnerA.clickId },
        start,
        "evt_resub_1",
      ),
    );
    const canceled = creemEvent(
      "subscription.canceled",
      creemSubscription({
        subscriptionId: "sub_resub_1",
        customerId: "cust_resub_1",
        email: "resub@example.com",
        productId: "prod_pro",
        status: "canceled",
        createdAt: at(start, 31 * DAY),
        metadata: { betterrewards_referral: partnerA.clickId },
      }),
      at(start, 31 * DAY),
      "evt_resub_cancel",
    );
    const canceledResponse = await deliverSigned(canceled);
    expect(await canceledResponse.json()).toMatchObject({
      outcomes: [{ result: "subscription_ended" }],
    });
    const [ended] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "creem:cust_resub_1"));
    expect(ended?.subscriptionStatus).toBe("expired");
    expect(ended?.subscriptionEndedAt).toBeInstanceOf(Date);

    // Expiry also ends a referral.
    await deliverSigned(
      subscriptionPayment(
        "sub_exp_1",
        "cust_exp_1",
        "tran_exp_1",
        { betterrewards_referral: partnerA.clickId },
        start,
        "evt_exp_1",
      ),
    );
    const expired = creemEvent(
      "subscription.expired",
      creemSubscription({
        subscriptionId: "sub_exp_1",
        customerId: "cust_exp_1",
        email: "expired@example.com",
        productId: "prod_pro",
        status: "active",
        createdAt: start,
        periodEnd: at(start, 30 * DAY),
        metadata: { betterrewards_referral: partnerA.clickId },
      }),
      at(start, 31 * DAY),
      "evt_exp_end",
    );
    const expiredResponse = await deliverSigned(expired);
    expect(await expiredResponse.json()).toMatchObject({
      outcomes: [{ result: "subscription_ended" }],
    });

    // The customer comes back with another partner's link after the subscription ended.
    const partnerB = await scenario(
      {},
      {
        codeSuffix: "resubB",
        partnerOverrides: { name: "Return Partner", email: "return@example.com" },
        clickAt: at(start, 32 * DAY),
      },
    );
    const returnPayment = await deliverSigned(
      subscriptionPayment(
        "sub_resub_2",
        "cust_resub_1",
        "tran_resub_2",
        { betterrewards_referral: partnerB.clickId },
        at(start, 33 * DAY),
        "evt_resub_2",
      ),
    );
    expect(await returnPayment.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200, decision: "reattributed_click" }],
    });
    const [reattributed] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "creem:cust_resub_1"));
    expect(reattributed?.partnerId).toBe(partnerB.partnerId);
    expect(await ledgerLines(partnerB.partnerId)).toEqual(["earning 200 pending"]);
  });

  it("14. treats duplicate deliveries as no-ops and reaches the same ledger in shuffled order", async () => {
    await configure();
    const ordered = await scenario({}, { codeSuffix: "orderA" });
    const shuffled = await scenario({}, { codeSuffix: "orderB" });
    const start = NOW;
    const subscriptionEvents = (
      partner: { clickId: string | null },
      customerId: string,
      label: string,
    ) => [
      creemEvent(
        "subscription.paid",
        creemSubscription({
          subscriptionId: `sub_${label}_1`,
          customerId,
          email: `${label}@example.com`,
          productId: "prod_pro",
          createdAt: start,
          metadata: partner.clickId ? { betterrewards_referral: partner.clickId } : null,
          lastTransaction: {
            id: `tran_${label}_1`,
            amountPaid: 1210,
            taxAmount: 210,
            createdAt: start,
          },
        }),
        start,
        `evt_${label}_1`,
      ),
      creemEvent(
        "subscription.paid",
        creemSubscription({
          subscriptionId: `sub_${label}_1`,
          customerId,
          email: `${label}@example.com`,
          productId: "prod_pro",
          createdAt: start,
          metadata: partner.clickId ? { betterrewards_referral: partner.clickId } : null,
          lastTransaction: {
            id: `tran_${label}_2`,
            amountPaid: 1210,
            taxAmount: 210,
            createdAt: at(start, 10 * DAY),
          },
        }),
        at(start, 10 * DAY),
        `evt_${label}_2`,
      ),
    ];
    const orderedEvents = subscriptionEvents(ordered, "cust_order_a", "ordered");
    for (const event of orderedEvents) {
      expect((await deliverSigned(event)).status).toBe(200);
    }
    const duplicate = await deliverSigned(orderedEvents[0]!);
    expect(await duplicate.json()).toMatchObject({ received: true, duplicate: true });
    expect(await ledgerLines(ordered.partnerId)).toEqual([
      "earning 200 pending",
      "earning 200 pending",
    ]);

    const shuffledEvents = subscriptionEvents(shuffled, "cust_order_b", "shuffled");
    for (const event of [shuffledEvents[1]!, shuffledEvents[0]!, shuffledEvents[1]!]) {
      expect((await deliverSigned(event)).status).toBe(200);
    }
    expect(await ledgerLines(shuffled.partnerId)).toEqual(await ledgerLines(ordered.partnerId));
  });

  it("15. excludes tax, applies discounts and keeps zero-decimal currencies in minor units", async () => {
    await configure();
    const partner = await scenario();
    const taxable = await deliverSigned(
      paymentEvent(partner, { transactionId: "tran_tax", customerId: "cust_tax_1" }),
    );
    expect(await taxable.json()).toMatchObject({ outcomes: [{ result: "earned", amount: 200 }] });

    const discounted = await deliverSigned(
      paymentEvent(partner, {
        transactionId: "tran_discount",
        customerId: "cust_tax_2",
        amountPaid: 968,
        taxAmount: 168,
        discountAmount: 200,
      }),
    );
    expect(await discounted.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 160 }],
    });

    const jpy = await deliverSigned(
      paymentEvent(partner, {
        transactionId: "tran_jpy",
        customerId: "cust_tax_3",
        amountPaid: 1100,
        taxAmount: 100,
        currency: "JPY",
      }),
    );
    expect(await jpy.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200, currency: "jpy" }],
    });
    const entries = await db.select().from(commissionEntries);
    expect(entries.find((entry) => entry.paymentKey === "creem:tran_jpy")).toMatchObject({
      amount: 200,
      currency: "jpy",
      commissionableRevenue: 1000,
    });
  });

  it("16. earns only on products a program selects (per-line web product eligibility)", async () => {
    await configure();
    const partner = await scenario({ webProductIds: ["prod_pro"] });
    const excluded = await deliverSigned(
      paymentEvent(partner, {
        transactionId: "tran_excluded",
        customerId: "cust_elig_1",
        productId: "prod_other",
      }),
    );
    expect(await excluded.json()).toMatchObject({
      outcomes: [{ result: "skipped", reason: "no_commissionable_revenue" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([]);

    const included = await deliverSigned(
      paymentEvent(partner, {
        transactionId: "tran_included",
        customerId: "cust_elig_2",
        productId: "prod_pro",
      }),
    );
    expect(await included.json()).toMatchObject({
      outcomes: [{ result: "earned", amount: 200 }],
    });
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "creem:tran_included"));
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entry!.id));
    expect(items.map((item) => [item.productId, item.amount, item.eligible])).toEqual([
      ["prod_pro", 1000, true],
    ]);
  });

  it("17. an install-check click credits nobody and records the attribution check", async () => {
    await configure();
    const partner = await scenario();
    const testClick = installCheckClickId(AUTH_SECRET);
    expect(testClick).toMatch(/^clk_[0-9a-f]{32}$/);
    const event = paymentEvent(partner, {
      transactionId: "tran_install",
      customerId: "cust_install",
      metadata: { betterrewards_referral: testClick },
    });
    const response = await deliverSigned(event);
    expect(await response.json()).toMatchObject({
      outcomes: [{ result: "unattributed", reason: "install_check" }],
    });
    expect(await ledgerLines(partner.partnerId)).toEqual([]);
    expect(await db.$count(referrals)).toBe(0);
    const [config] = await db.select().from(settings);
    expect(config?.attributionVerifiedAt).toBeInstanceOf(Date);
  });

  it("18. refuses webhooks without a valid signature, unconfigured intake and oversized bodies without recording", async () => {
    const event = creemEvent(
      "checkout.completed",
      creemCheckoutCompleted({
        customerId: "cust_security",
        email: "buyer@example.com",
        productId: "prod_pro",
        amountPaid: 1210,
        taxAmount: 210,
        transactionId: "tran_security",
      }),
      NOW,
      "evt_security",
    );
    // Not configured: 503.
    const unconfigured = await deliver(event);
    expect(unconfigured.status).toBe(503);

    await configure();
    // Missing signature (the shared helper's default Standard Webhooks headers are ignored).
    const missing = await deliver(event, { secret: CREEM_TEST_WEBHOOK_SECRET, signer: undefined });
    expect(missing.status).toBe(400);
    expect(await missing.text()).not.toContain("secret");

    // Wrong secret / invalid signature.
    const wrong = await deliverSigned(event, { secret: "whsec_not_the_secret" });
    expect(wrong.status).toBe(400);

    // Body too large: 413 before signature verification.
    const huge = await deliver(event, {
      body: "x".repeat(1024 * 1024 + 10),
      secret: CREEM_TEST_WEBHOOK_SECRET,
      signer: creemSigner,
    });
    expect(huge.status).toBe(413);

    expect(await db.$count(billingEvents)).toBe(0);
    expect(await db.$count(commissionEntries)).toBe(0);
  });

  it("19. setup validates the key, creates/reuses an endpoint (or accepts a manual secret), imports the catalog, disconnects and refuses env-managed edits", async () => {
    const api = fakeCreemApi();
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(api.fetchMock);
    const connector = creemConnector;
    const baseDeps = {
      db,
      env: ENV,
      jobs: JOBS,
      appUrl: "https://rewards.example.com",
      canEdit: true,
    };
    try {
      // Invalid key is refused and nothing is stored.
      const invalid = await saveCreemConfig(
        { db, env: ENV, appUrl: baseDeps.appUrl },
        { apiKey: "creem_test_invalid", mode: "sandbox" },
        "usr_owner",
      ).catch((error: unknown) => error);
      expect(invalid).toMatchObject({ code: "invalid_key" });
      expect(await db.$count(billingProviderConfigs)).toBe(0);
      api.calls.length = 0;

      // Valid key: creates the endpoint through the API and imports the catalog.
      const save = connector.admin.save;
      if (!save) throw new Error("creem has no save action");
      const created = await save.run(
        baseDeps,
        { apiKey: VALID_API_KEY, mode: "sandbox" },
        "usr_owner",
      );
      expect(created).toMatchObject({ ok: true, mode: "sandbox", webhook: "created" });
      const stored = await creemCredentials.read(db, ENV);
      expect(stored).toMatchObject({
        apiKey: VALID_API_KEY,
        webhookSecret: "whsec_created_1",
        webhookEndpointId: "wh_created_1",
        mode: "sandbox",
        source: "database",
      });
      const [storedRow] = await db
        .select()
        .from(billingProviderConfigs)
        .where(eq(billingProviderConfigs.provider, "creem"));
      expect(JSON.stringify(storedRow)).not.toContain("whsec_created_1");
      expect(JSON.stringify(storedRow)).not.toContain(VALID_API_KEY);
      const viewJson = JSON.stringify(await connector.admin.view(baseDeps));
      expect(viewJson).not.toContain("whsec_created_1");
      expect(viewJson).not.toContain(VALID_API_KEY);
      expect(await connector.connection(db, ENV)).toMatchObject({
        connected: true,
        verified: true,
        mode: "sandbox",
      });
      const view = await connector.admin.view(baseDeps);
      expect(view).toMatchObject({
        connected: true,
        verified: true,
        webhookEndpointManaged: true,
        webhookSecretConfigured: true,
        apiKeyConfigured: true,
        requiredEvents: [...CREEM_REQUIRED_EVENTS],
      });
      expect(view.catalog.map((product) => product.id)).toContain("prod_creem_1");
      const products = await db.select().from(webProducts).where(eq(webProducts.provider, "creem"));
      expect(products.map((product) => product.id)).toEqual(["prod_creem_1"]);
      const prices = await db
        .select()
        .from(webPrices)
        .where(eq(webPrices.productId, "prod_creem_1"));
      expect(prices.map((price) => price.id)).toContain("pprice_creem_1");
      const webhookCalls = () =>
        api.calls.filter((call) => call.method === "POST" && call.path === "/v1/webhooks");
      expect(webhookCalls()).toHaveLength(1);
      expect(webhookCalls()[0]?.body).toMatchObject({
        url: "https://rewards.example.com/api/webhooks/billing/creem",
        events: [...CREEM_REQUIRED_EVENTS],
      });
      expect(api.calls.every((call) => call.apiKey === VALID_API_KEY)).toBe(true);

      // Saving again reuses the endpoint and its secret (fetched through the secret endpoint).
      const again = await save.run(
        baseDeps,
        { apiKey: VALID_API_KEY, mode: "sandbox" },
        "usr_owner",
      );
      expect(again).toMatchObject({ webhook: "exists" });
      expect(webhookCalls()).toHaveLength(1);
      expect((await creemCredentials.read(db, ENV)).webhookSecret).toBe("whsec_created_1");

      // Test connection checks the key.
      expect(await connector.admin.test?.(baseDeps)).toMatchObject({ ok: true, mode: "sandbox" });

      // Disconnect deletes the managed endpoint and removes stored credentials.
      await connector.admin.disconnect?.(baseDeps, "usr_owner");
      expect(
        api.calls.some(
          (call) => call.method === "DELETE" && call.path === "/v1/webhooks/wh_created_1",
        ),
      ).toBe(true);
      expect(await db.$count(billingProviderConfigs)).toBe(0);
      expect(await connector.connection(db, ENV)).toMatchObject({
        connected: false,
        verified: false,
      });

      // Manual signing-secret path: no endpoint created, marked manual.
      const manual = await save.run(
        baseDeps,
        {
          apiKey: VALID_API_KEY,
          webhookSecret: "whsec_manual_secret_123",
          mode: "sandbox",
        },
        "usr_owner",
      );
      expect(manual).toMatchObject({ webhook: "manual" });
      const manualView = await connector.admin.view(baseDeps);
      expect(manualView).toMatchObject({
        webhookEndpointManaged: false,
        webhookSecretConfigured: true,
      });
      expect((await creemCredentials.read(db, ENV)).webhookSecret).toBe("whsec_manual_secret_123");

      // A local URL cannot be reached by Creem: keep the key and ask for a manual secret.
      const local = await save.run(
        { ...baseDeps, appUrl: "http://localhost:3000" },
        { apiKey: VALID_API_KEY, mode: "sandbox" },
        "usr_owner",
      );
      expect(local).toMatchObject({ webhook: "needs_public_url" });
      expect((await creemCredentials.read(db, ENV)).webhookEndpointId).toBeNull();
      await connector.admin.disconnect?.(baseDeps, "usr_owner");

      // Endpoint API failure falls back to the manual signing-secret path.
      const failing = fakeCreemApi({ failEndpointCalls: true });
      spy.mockImplementation(failing.fetchMock);
      const fallback = await save.run(
        baseDeps,
        { apiKey: VALID_API_KEY, mode: "sandbox" },
        "usr_owner",
      );
      expect(fallback).toMatchObject({ webhook: "failed" });
      expect((await creemCredentials.read(db, ENV)).webhookSecret).toBeNull();
      const fallbackView = await connector.admin.view(baseDeps);
      expect(fallbackView.webhookEndpointManaged).toBe(false);
      expect(fallbackView.webhookSecretConfigured).toBe(false);

      // A live key is plain `creem_…`: the environment is found by asking Creem, so the webhook is
      // created like for a test key. The test endpoint's secret is not carried over.
      await save.run(
        baseDeps,
        { apiKey: VALID_API_KEY, webhookSecret: "whsec_test_mode" },
        "usr_owner",
      );
      const LIVE = { apiKey: "creem_fixture_key", host: "api.creem.io" };
      const limitedLive = fakeCreemApi({ ...LIVE, failEndpointCalls: true });
      spy.mockImplementation(limitedLive.fetchMock);
      expect(await save.run(baseDeps, { apiKey: LIVE.apiKey }, "usr_owner")).toMatchObject({
        mode: "live",
        webhook: "failed",
      });
      expect((await connector.admin.view(baseDeps)).webhookSecretConfigured).toBe(false);

      // The key may now create webhooks: saving again without typing it keeps the saved one.
      const live = fakeCreemApi(LIVE);
      spy.mockImplementation(live.fetchMock);
      expect(await save.run(baseDeps, { apiKey: "" }, "usr_owner")).toMatchObject({
        mode: "live",
        webhook: "created",
      });
      expect(await connector.admin.view(baseDeps)).toMatchObject({
        connected: true,
        verified: true,
        mode: "live",
        webhookEndpointManaged: true,
      });
      expect(await creemCredentials.read(db, ENV)).toMatchObject({ apiKey: LIVE.apiKey });
      // An older test key without the prefix is found too.
      const oldTest = fakeCreemApi({ apiKey: "creem_old_test_key" });
      spy.mockImplementation(oldTest.fetchMock);
      expect(await save.run(baseDeps, { apiKey: "creem_old_test_key" }, "usr_owner")).toMatchObject(
        { mode: "sandbox", webhook: "created" },
      );

      // Environment-managed credentials override and refuse edits/removal.
      const managedEnv = {
        AUTH_SECRET,
        CREEM_API_KEY: "creem_test_env_key",
        CREEM_WEBHOOK_SECRET: "whsec_env_secret",
      };
      const managedDeps = { ...baseDeps, env: managedEnv };
      expect(await connector.admin.view(managedDeps)).toMatchObject({
        source: "environment",
        apiKeyConfigured: true,
        webhookSecretConfigured: true,
        mode: "sandbox",
      });
      await expect(
        save.run(managedDeps, { apiKey: VALID_API_KEY, mode: "sandbox" }, "usr_owner"),
      ).rejects.toMatchObject({ code: "managed_by_environment" });
      await expect(connector.admin.disconnect?.(managedDeps, "usr_owner")).rejects.toMatchObject({
        code: "managed_by_environment",
      });

      // No configured key: testing the connection says so.
      await connector.admin.disconnect?.(baseDeps, "usr_owner");
      await expect(connector.admin.test?.(baseDeps)).rejects.toMatchObject({
        code: "not_configured",
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("20. creates partner codes from a coupon template, toggles and checks them, and maps an existing code", async () => {
    const api = fakeCreemApi({
      existingDiscounts: [
        {
          id: "dis_taken",
          status: "active",
          name: "Taken code",
          code: "TAKEN10",
          type: "percentage",
          percentage: 10,
          amount: 10,
          duration: "once",
          duration_in_months: null,
          applies_to_products: ["prod_creem_1"],
        },
        {
          id: "dis_existing",
          status: "active",
          name: "Existing partner code",
          code: "EXISTING15",
          type: "percentage",
          percentage: 15,
          amount: 15,
          duration: "repeating",
          duration_in_months: 3,
          applies_to_products: ["prod_creem_1"],
        },
      ],
    });
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(api.fetchMock);
    try {
      await creemCredentials.save(db, ENV, {
        apiKey: VALID_API_KEY,
        webhookSecret: CREEM_TEST_WEBHOOK_SECRET,
        mode: "sandbox",
        actorUserId: "usr_owner",
      });
      const issuer = await creemConnector.promotionCodes({ db, env: ENV });
      if (!issuer) throw new Error("Creem did not offer promotion codes");

      // Program coupon is an encoded template; partner creation makes a Creem discount.
      const programId = await createProgramForTest(
        db,
        {
          name: "Discount Program",
          discount: { bps: 1000, duration: "once", months: null },
          webProductIds: ["prod_pro"],
        },
        { promotions: issuer },
      );
      const [programRow] = await db
        .select({ couponId: programs.couponId })
        .from(programs)
        .where(eq(programs.id, programId));
      const couponId = programRow?.couponId;
      expect(couponId).toMatch(/^brc1_/);
      expect(decodeCouponTemplate(couponId ?? "")).toMatchObject({
        percentOff: 10,
        duration: "once",
        appliesToProducts: ["prod_pro"],
      });

      const partnerId = await createPartnerForTest(
        db,
        programId,
        { name: "Code Partner", email: "code-partner@example.com" },
        { promotions: issuer },
      );
      const [codeRow] = await db
        .select()
        .from(promotionCodes)
        .where(eq(promotionCodes.partnerId, partnerId));
      expect(codeRow).toMatchObject({ origin: "created", active: true });
      const createCall = api.calls.find(
        (call) => call.method === "POST" && call.path === "/v1/discounts",
      );
      expect(createCall?.body).toMatchObject({
        code: codeRow?.code,
        type: "percentage",
        percentage: 10,
        duration: "once",
        applies_to_products: ["prod_pro"],
      });

      // Off deletes the Creem discount; on makes the same code again and records its new id.
      await syncPromotionCode(db, issuer, codeRow!, false);
      expect(
        api.calls.some(
          (call) =>
            call.method === "DELETE" && call.path === `/v1/discounts/${codeRow?.externalId}/delete`,
        ),
      ).toBe(true);
      expect(await issuer.promotionCodeActive(codeRow!.externalId)).toBe(false);
      expect(await syncPromotionCode(db, issuer, codeRow!, true)).toBe(true);
      const [reopened] = await db
        .select()
        .from(promotionCodes)
        .where(eq(promotionCodes.id, codeRow!.id));
      expect(reopened).toMatchObject({ active: true, code: codeRow!.code });
      expect(reopened!.externalId).not.toBe(codeRow!.externalId);
      expect(await issuer.promotionCodeActive(reopened!.externalId)).toBe(true);
      await syncPromotionCode(db, issuer, reopened!, false);
      expect(await issuer.isPromotionCodeTaken("TAKEN10")).toBe(true);
      expect(await issuer.isPromotionCodeTaken("MISSING")).toBe(false);
      expect(
        await issuer.createCoupon({
          name: "Template",
          percentOff: 15,
          duration: "repeating",
          durationInMonths: 2,
          appliesToProducts: ["prod_pro"],
        }),
      ).toMatch(/^brc1_/);

      // Map an existing provider code to another partner: rebuild its template.
      const partnerB = await createPartnerForTest(db, programId, {
        name: "Mapped Partner",
        email: "mapped@example.com",
      });
      await mapPromotionCode(db, issuer, partnerB, "dis_existing", "usr_owner");
      const [mapped] = await db
        .select()
        .from(promotionCodes)
        .where(
          and(
            eq(promotionCodes.partnerId, partnerB),
            eq(promotionCodes.externalId, "dis_existing"),
          ),
        );
      expect(mapped).toMatchObject({ code: "EXISTING15", origin: "mapped", active: true });
      expect(decodeCouponTemplate(mapped?.couponId ?? "")).toMatchObject({
        percentOff: 15,
        duration: "repeating",
        durationInMonths: 3,
        appliesToProducts: ["prod_creem_1"],
      });

      // Direct client errors are typed and include the status.
      const client = createCreemClient({
        apiKey: "wrong-key",
        mode: "sandbox",
        fetch: api.fetchMock,
      });
      await expect(client.listProducts()).rejects.toBeInstanceOf(CreemApiError);
    } finally {
      spy.mockRestore();
    }
  });
});
