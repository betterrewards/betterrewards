import { describe, expect, it, vi } from "vitest";
import {
  createDodoClient,
  DODO_LIVE_BASE_URL,
  DODO_TEST_BASE_URL,
  DodoApiError,
  dodoModeFromApiKey,
  verifyDodoApiKey,
} from "~/server/billing/providers/dodo/client";
import { createDodoPromotionCodeIssuer } from "~/server/billing/providers/dodo/promotion-codes";
import { decodeCouponTemplate, encodeCouponTemplate } from "~/server/billing/web/coupons";

type Call = { url: URL; method: string; body: unknown; auth: string | null };

type FetchImpl = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function fakeFetch(handler: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = vi.fn<FetchImpl>(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const headers = new Headers(init?.headers);
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      auth: headers.get("authorization"),
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  });
  return { fetch: impl as unknown as typeof fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const endpoint = (id: string, url = "https://rewards.example.com/api/webhooks/billing/dodo") => ({
  id,
  url,
  description: "betterrewards billing",
  filter_types: ["payment.succeeded"],
  metadata: { created_by: "betterrewards" },
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

describe("Dodo Payments client", () => {
  it("uses the test/live base URL by mode and sends Bearer auth", async () => {
    const fake = fakeFetch(() => json({ business_id: "bus_1", live_mode: true }));
    const live = createDodoClient({ apiKey: "dodo_live_key", mode: "live", fetch: fake.fetch });
    await expect(live.verifyCredentials()).resolves.toEqual({
      businessId: "bus_1",
      businessName: null,
      liveMode: true,
      mode: "live",
    });
    expect(fake.calls[0]?.url.origin).toBe(DODO_LIVE_BASE_URL);
    expect(fake.calls[0]?.url.pathname).toBe("/me");
    expect(fake.calls[0]?.auth).toBe("Bearer dodo_live_key");

    const test = createDodoClient({ apiKey: "dodo_test_key", mode: "sandbox", fetch: fake.fetch });
    expect(test.baseUrl).toBe(DODO_TEST_BASE_URL);
    expect(dodoModeFromApiKey("dodo_test_abc")).toBe("sandbox");
    expect(dodoModeFromApiKey("dodo_live_abc")).toBe("live");
    expect(dodoModeFromApiKey("legacy_key")).toBeNull();
  });

  it("detects the mode by probing the server that accepts the key", async () => {
    const fake = fakeFetch((call) => {
      if (call.url.origin === DODO_TEST_BASE_URL) return json({ message: "Unauthorized" }, 401);
      return json({ business_id: "bus_live", business_name: "Acme", live_mode: true });
    });
    const account = await verifyDodoApiKey({ apiKey: "legacy_key", fetch: fake.fetch });
    expect(account.mode).toBe("live");
    expect(account.client.baseUrl).toBe(DODO_LIVE_BASE_URL);
    expect(fake.calls.map((call) => call.url.origin)).toEqual([
      DODO_TEST_BASE_URL,
      DODO_LIVE_BASE_URL,
    ]);

    const invalid = fakeFetch(() => json({ message: "Unauthorized" }, 401));
    await expect(
      verifyDodoApiKey({ apiKey: "dodo_test_bad", fetch: invalid.fetch }),
    ).rejects.toMatchObject({
      status: 401,
    });
    expect(invalid.calls).toHaveLength(2);

    const offline = fakeFetch(() => Promise.reject(new Error("offline")));
    await expect(
      verifyDodoApiKey({ apiKey: "dodo_test_key", fetch: offline.fetch }),
    ).rejects.toThrow("offline");
  });

  it("paginates products and maps one-time and recurring prices to the web catalog", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      product_id: `pdt_${index}`,
      name: index === 0 ? "Monthly" : `Product ${index}`,
      is_recurring: index === 0,
      metadata: {},
      tax_category: "digital_products",
      price_detail:
        index === 0
          ? {
              type: "recurring_price",
              currency: "USD",
              price: 2900,
              payment_frequency_count: 1,
              payment_frequency_interval: "Month",
            }
          : { type: "one_time_price", currency: "EUR", price: 500 + index },
    }));
    const fake = fakeFetch((call) => {
      const page = Number(call.url.searchParams.get("page_number") ?? 0);
      if (call.url.pathname !== "/products") return json({ message: "not found" }, 404);
      return json({
        items:
          page === 0
            ? firstPage
            : [
                {
                  product_id: "pdt_last",
                  name: null,
                  price_detail: { type: "one_time_price", currency: "JPY", price: 1500 },
                },
              ],
      });
    });
    const client = createDodoClient({ apiKey: "dodo_test_key", fetch: fake.fetch });
    const catalog = await client.listCatalog();
    expect(catalog).toHaveLength(101);
    expect(catalog[0]).toEqual({
      id: "pdt_0",
      name: "Monthly",
      active: true,
      prices: [
        {
          id: "pdt_0:price",
          currency: "usd",
          unitAmount: 2900,
          interval: "month",
          intervalCount: 1,
          active: true,
        },
      ],
    });
    expect(catalog[100]).toMatchObject({ id: "pdt_last", name: "pdt_last" });
    expect(catalog[100]?.prices[0]).toMatchObject({
      currency: "jpy",
      unitAmount: 1500,
      interval: null,
    });
    expect(fake.calls[0]?.url.searchParams.get("page_size")).toBe("100");
    expect(fake.calls[1]?.url.searchParams.get("page_number")).toBe("1");
  });

  it("creates, updates, looks up and disables discounts and maps API errors", async () => {
    const discount = {
      discount_id: "dsc_1",
      code: "SAVE20",
      type: "percentage",
      amount: 2000,
      times_used: 0,
      restricted_to: ["pdt_1"],
      metadata: {},
    };
    const fake = fakeFetch((call) => {
      if (call.method === "POST" && call.url.pathname === "/discounts") return json(discount);
      if (call.method === "PATCH" && call.url.pathname === "/discounts/dsc_1")
        return json({ ...discount, ...(call.body as object) });
      if (call.method === "GET" && call.url.pathname === "/discounts/code/save20")
        return json(discount);
      if (call.method === "GET" && call.url.pathname === "/discounts/code/used") {
        return json({ message: "expired" }, 422);
      }
      if (call.method === "DELETE" && call.url.pathname === "/discounts/dsc_1")
        return new Response(null, { status: 204 });
      if (call.method === "GET" && call.url.pathname === "/discounts/missing") {
        return json({ message: "Discount not found", error_code: "NOT_FOUND" }, 404);
      }
      return json({ message: "boom" }, 500);
    });
    const client = createDodoClient({ apiKey: "dodo_test_key", fetch: fake.fetch });
    await expect(
      client.createDiscount({
        type: "percentage",
        amount: 2000,
        code: "SAVE20",
        restricted_to: ["pdt_1"],
        subscription_cycles: 3,
      }),
    ).resolves.toMatchObject({ discount_id: "dsc_1" });
    expect(fake.calls[0]?.body).toMatchObject({
      type: "percentage",
      amount: 2000,
      code: "SAVE20",
      restricted_to: ["pdt_1"],
      subscription_cycles: 3,
    });
    await expect(client.getDiscountByCode("save20")).resolves.toMatchObject({ code: "SAVE20" });
    await expect(client.getDiscountByCode("used")).resolves.toBeNull();
    await expect(client.getDiscount("missing")).resolves.toBeNull();
    await expect(client.disableDiscount("dsc_1")).resolves.toMatchObject({
      expires_at: "1970-01-01T00:00:00.000Z",
    });
    await expect(client.deleteDiscount("dsc_1")).resolves.toBeUndefined();
    await expect(client.updateDiscount("other", { amount: 1000 })).rejects.toMatchObject({
      status: 500,
      message: "boom",
      code: null,
    });
    expect(fake.calls.at(-1)?.auth).toBe("Bearer dodo_test_key");
  });

  it("creates, lists with cursor pagination, updates and deletes webhook endpoints and reads secrets", async () => {
    const fake = fakeFetch((call) => {
      if (call.method === "POST" && call.url.pathname === "/webhooks")
        return json(endpoint("whk_1"));
      if (call.method === "GET" && call.url.pathname === "/webhooks") {
        const iterator = call.url.searchParams.get("iterator");
        if (!iterator) return json({ data: [endpoint("whk_1")], done: false, iterator: "next" });
        return json({
          data: [endpoint("whk_2", "https://other.example.com")],
          done: true,
          iterator: null,
        });
      }
      if (call.method === "GET" && call.url.pathname === "/webhooks/whk_1")
        return json(endpoint("whk_1"));
      if (call.method === "PATCH" && call.url.pathname === "/webhooks/whk_1")
        return json({ ...endpoint("whk_1"), ...(call.body as object) });
      if (call.method === "GET" && call.url.pathname === "/webhooks/whk_1/secret")
        return json({ secret: "whsec_test_secret" });
      if (call.method === "DELETE" && call.url.pathname === "/webhooks/whk_1")
        return json({ deleted: true });
      if (call.method === "GET" && call.url.pathname === "/subscriptions/sub_1")
        return json({
          subscription_id: "sub_1",
          product_id: "pdt_1",
          metadata: {},
          created_at: "2026-01-01T00:00:00Z",
        });
      if (call.method === "GET" && call.url.pathname === "/subscriptions/sub_missing")
        return json({ message: "Not found" }, 404);
      return json({ message: "not found" }, 404);
    });
    const client = createDodoClient({ apiKey: "dodo_test_key", fetch: fake.fetch });
    await expect(
      client.createWebhookEndpoint({
        url: "https://rewards.example.com/api/webhooks/billing/dodo",
        filter_types: ["payment.succeeded"],
        metadata: { created_by: "betterrewards" },
      }),
    ).resolves.toMatchObject({ id: "whk_1" });
    const endpoints = await client.listWebhookEndpoints();
    expect(endpoints.map((entry) => entry.id)).toEqual(["whk_1", "whk_2"]);
    expect(
      fake.calls
        .find((call) => call.url.pathname === "/webhooks" && call.method === "GET")
        ?.url.searchParams.get("limit"),
    ).toBe("100");
    await expect(client.getWebhookEndpoint("whk_1")).resolves.toMatchObject({ id: "whk_1" });
    await expect(client.updateWebhookEndpoint("whk_1", { disabled: false })).resolves.toMatchObject(
      { id: "whk_1" },
    );
    await expect(client.getWebhookSecret("whk_1")).resolves.toBe("whsec_test_secret");
    await expect(client.deleteWebhookEndpoint("whk_1")).resolves.toBeUndefined();
    await expect(client.getSubscription("sub_1")).resolves.toMatchObject({ product_id: "pdt_1" });
    await expect(client.getSubscription("sub_missing")).resolves.toBeNull();
    expect(new DodoApiError(400, "bad").name).toBe("DodoApiError");
  });

  it("maps promotion code templates to Dodo percentage discounts and toggles them reversibly", async () => {
    const discounts = new Map<string, Record<string, unknown>>();
    const fake = fakeFetch((call) => {
      if (call.method === "POST" && call.url.pathname === "/discounts") {
        const body = call.body as Record<string, unknown>;
        const created = {
          discount_id: "dsc_created",
          type: "percentage",
          code: body.code,
          amount: body.amount,
          name: body.name,
          restricted_to: body.restricted_to ?? [],
          subscription_cycles: body.subscription_cycles ?? null,
          expires_at: null,
          times_used: 0,
          metadata: body.metadata ?? {},
        };
        discounts.set("dsc_created", created);
        return json(created);
      }
      if (call.method === "GET" && call.url.pathname === "/discounts") {
        if ((call.url.searchParams.get("code") ?? "").length > 50) {
          return json({ message: "code: must be no more than 50 characters" }, 400);
        }
        // The list's filter matches any part of a code, whatever its case.
        const part = (call.url.searchParams.get("code") ?? "").toUpperCase();
        return json({
          items: [{ ...discounts.get("dsc_created"), discount_id: "dsc_longer", code: "KIM20B" }]
            .concat([...discounts.values()] as never[])
            .filter((discount) => discount.code.includes(part)),
        });
      }
      if (call.method === "GET" && call.url.pathname.startsWith("/discounts/code/")) {
        const code = decodeURIComponent(call.url.pathname.slice("/discounts/code/".length));
        const found = [...discounts.values()].find((discount) => discount.code === code);
        return found ? json(found) : json({ message: "not found" }, 404);
      }
      if (call.method === "GET" && call.url.pathname.startsWith("/discounts/")) {
        const id = call.url.pathname.slice("/discounts/".length);
        const found = discounts.get(id);
        return found ? json(found) : json({ message: "not found" }, 404);
      }
      if (call.method === "PATCH" && call.url.pathname.startsWith("/discounts/")) {
        const id = call.url.pathname.slice("/discounts/".length);
        const found: Record<string, unknown> = Object.assign({}, discounts.get(id), call.body);
        discounts.set(id, found);
        return json(found);
      }
      return json({ message: "unexpected" }, 500);
    });
    const client = createDodoClient({
      apiKey: "dodo_test_key",
      fetch: fake.fetch,
      now: () => new Date("2026-06-10T08:00:00.000Z"),
    });
    const issuer = createDodoPromotionCodeIssuer(
      client,
      () => new Date("2026-06-10T08:00:00.000Z"),
    );
    const template = {
      name: "20% off",
      percentOff: 20,
      duration: "repeating" as const,
      durationInMonths: 3,
      appliesToProducts: ["pdt_1"],
    };
    const couponId = await issuer.createCoupon(template);
    expect(couponId).toMatch(/^brc1_/);
    expect(decodeCouponTemplate(couponId)).toEqual(template);
    const created = await issuer.createPromotionCode({
      couponId,
      code: "kim20",
      metadata: { betterrewards_partner_id: "ptr_1" },
    });
    expect(created).toEqual({ id: "dsc_created", code: "KIM20" });
    expect(fake.calls.find((call) => call.method === "POST")?.body).toMatchObject({
      type: "percentage",
      amount: 2000,
      code: "KIM20",
      restricted_to: ["pdt_1"],
      subscription_cycles: 3,
      metadata: { betterrewards_partner_id: "ptr_1" },
    });
    await expect(issuer.isPromotionCodeTaken("kim20")).resolves.toBe(true);
    await expect(issuer.isPromotionCodeTaken("unknown")).resolves.toBe(false);
    const found = await issuer.findPromotionCodes(["Kim20", "KIM2", "unknown", "X".repeat(51)]);
    expect([...found]).toMatchObject([["kim20", { id: "dsc_created", code: "KIM20" }]]);
    expect(decodeCouponTemplate(found.get("kim20")?.couponId ?? "")).toEqual(template);
    await expect(issuer.retrievePromotionCode("dsc_created")).resolves.toMatchObject({
      id: "dsc_created",
      code: "KIM20",
    });
    const rebuilt = await issuer.retrievePromotionCode("dsc_created");
    expect(rebuilt && decodeCouponTemplate(rebuilt.couponId)).toEqual(template);
    await expect(issuer.promotionCodeActive("dsc_created")).resolves.toBe(true);
    await issuer.setPromotionCodeActive("dsc_created", false);
    await expect(issuer.promotionCodeActive("dsc_created")).resolves.toBe(false);
    expect((await issuer.findPromotionCodes(["KIM20"])).size).toBe(0);
    expect(discounts.get("dsc_created")?.expires_at).toBe("1970-01-01T00:00:00.000Z");
    await issuer.setPromotionCodeActive("dsc_created", false);
    await issuer.setPromotionCodeActive("dsc_created", true);
    await expect(issuer.promotionCodeActive("dsc_created")).resolves.toBe(true);
    expect(discounts.get("dsc_created")?.expires_at).toBeNull();
    await expect(issuer.setPromotionCodeActive("missing", true)).rejects.toMatchObject({
      status: 404,
    });
    await expect(issuer.retrievePromotionCode("missing")).resolves.toBeNull();
    await expect(issuer.promotionCodeActive("missing")).resolves.toBeNull();
    await expect(
      issuer.createPromotionCode({ couponId, code: "ab", metadata: {} }),
    ).rejects.toMatchObject({ code: "invalid_code" });
    expect(encodeCouponTemplate(template)).toBe(couponId);
  });
});
