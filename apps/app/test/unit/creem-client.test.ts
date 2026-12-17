import { describe, expect, it } from "vitest";
import {
  CREEM_API_BASE,
  createCreemClient,
  CreemApiError,
  creemModeFromKey,
} from "~/server/billing/providers/creem/client";

type Recorded = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(
  respond: (input: { url: URL; method: string; body: unknown }) => Response | Promise<Response>,
) {
  const calls: Recorded[] = [];
  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body =
      typeof init?.body === "string" && init.body.length > 0 ? JSON.parse(init.body) : null;
    calls.push({ url: `${url.pathname}${url.search}`, method, headers, body });
    return respond({ url, method, body });
  }) as typeof fetch;
  return { fetchMock, calls };
}

describe("Creem client", () => {
  it("selects the base URL and mode from the key prefix and sends x-api-key", async () => {
    expect(CREEM_API_BASE).toEqual({
      sandbox: "https://test-api.creem.io/v1",
      live: "https://api.creem.io/v1",
    });
    expect(creemModeFromKey("creem_test_abc")).toBe("sandbox");
    expect(creemModeFromKey("creem_live_abc")).toBe("live");
    expect(creemModeFromKey("creem_other")).toBeNull();
    expect(creemModeFromKey("creem_live_")).toBe("live");

    const { fetchMock, calls } = fakeFetch(({ url }) => {
      expect(url.origin).toBe("https://test-api.creem.io");
      return jsonResponse({ items: [], pagination: { next_page: null } });
    });
    const client = createCreemClient({
      apiKey: "creem_test_key",
      mode: "sandbox",
      fetch: fetchMock,
    });
    expect(client.mode).toBe("sandbox");
    expect(client.baseUrl).toBe("https://test-api.creem.io/v1");
    expect(await client.verifyCredentials()).toBe(true);
    expect(calls[0]?.headers["x-api-key"]).toBe("creem_test_key");
    expect(calls[0]?.headers.accept).toBe("application/json");
    const verifyUrl = new URL(calls[0]?.url ?? "", "https://test-api.creem.io");
    expect(verifyUrl.pathname).toBe("/v1/products/search");
    expect(verifyUrl.searchParams.get("page_number")).toBe("1");
    expect(verifyUrl.searchParams.get("page_size")).toBe("1");

    const live = createCreemClient({ apiKey: "creem_live_key", mode: "live", fetch: fetchMock });
    expect(live.baseUrl).toBe("https://api.creem.io/v1");
  });

  it("verifies credentials: false on 401/403, typed errors otherwise", async () => {
    const unauthorized = fakeFetch(() =>
      jsonResponse({ status: 401, error: "Unauthorized", message: ["Invalid API Key"] }, 401),
    );
    const client401 = createCreemClient({
      apiKey: "bad",
      mode: "sandbox",
      fetch: unauthorized.fetchMock,
    });
    expect(await client401.verifyCredentials()).toBe(false);

    const forbidden = fakeFetch(() => jsonResponse({ status: 403, error: "Forbidden" }, 403));
    expect(
      await createCreemClient({
        apiKey: "bad",
        mode: "sandbox",
        fetch: forbidden.fetchMock,
      }).verifyCredentials(),
    ).toBe(false);

    const broken = fakeFetch(() =>
      jsonResponse(
        { trace_id: "t1", status: 500, error: "Internal Server Error", message: ["Boom", "later"] },
        500,
      ),
    );
    const client500 = createCreemClient({
      apiKey: "bad",
      mode: "sandbox",
      fetch: broken.fetchMock,
    });
    await expect(client500.verifyCredentials()).rejects.toMatchObject({
      name: "CreemApiError",
      status: 500,
      message: "Boom; later",
      code: "Internal Server Error",
    });
    await expect(client500.verifyCredentials()).rejects.toBeInstanceOf(CreemApiError);

    const garbage = fakeFetch(() => new Response("not json", { status: 502 }));
    const client502 = createCreemClient({
      apiKey: "bad",
      mode: "sandbox",
      fetch: garbage.fetchMock,
    });
    await expect(client502.listProducts()).rejects.toMatchObject({
      status: 502,
      message: "Creem API returned HTTP 502",
    });
  });

  it("paginates products and builds the catalog with price versions and a product-price fallback", async () => {
    const { fetchMock, calls } = fakeFetch(({ url }) => {
      if (url.pathname === "/v1/products/search") {
        const page = url.searchParams.get("page_number");
        if (page === "1") {
          return jsonResponse({
            items: [
              {
                id: "prod_1",
                name: "Pro",
                price: 1000,
                currency: "USD",
                billing_type: "recurring",
                recurring_interval: "month",
                recurring_interval_count: 1,
                status: "active",
              },
            ],
            pagination: { next_page: 2 },
          });
        }
        return jsonResponse({
          items: [
            {
              id: "prod_2",
              name: "Legacy",
              price: 500,
              currency: "EUR",
              billing_type: "onetime",
              status: "archived",
            },
          ],
          pagination: { next_page: null },
        });
      }
      if (url.pathname === "/v1/products/prod_1/prices") {
        return jsonResponse({
          items: [
            {
              id: "pprice_1",
              price: 1000,
              currency: "USD",
              recurring_interval: "month",
              recurring_interval_count: 1,
              current: true,
            },
            {
              id: "pprice_old",
              price: 900,
              currency: "USD",
              recurring_interval: "month",
              recurring_interval_count: 1,
              current: false,
            },
          ],
        });
      }
      if (url.pathname === "/v1/products/prod_2/prices") {
        return jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      return jsonResponse({ status: 404 }, 404);
    });
    const client = createCreemClient({
      apiKey: "creem_test_key",
      mode: "sandbox",
      fetch: fetchMock,
    });

    const products = await client.listProducts();
    expect(products.map((product) => product.id)).toEqual(["prod_1", "prod_2"]);
    expect(calls.filter((call) => call.url.includes("/products/search"))).toHaveLength(2);

    const catalog = await client.listCatalog();
    expect(catalog).toEqual([
      {
        id: "prod_1",
        name: "Pro",
        active: true,
        prices: [
          {
            id: "pprice_1",
            currency: "usd",
            unitAmount: 1000,
            interval: "month",
            intervalCount: 1,
            active: true,
          },
          {
            id: "pprice_old",
            currency: "usd",
            unitAmount: 900,
            interval: "month",
            intervalCount: 1,
            active: false,
          },
        ],
      },
      {
        id: "prod_2",
        name: "Legacy",
        active: false,
        prices: [
          {
            id: "prod_2_price",
            currency: "eur",
            unitAmount: 500,
            interval: null,
            intervalCount: null,
            active: true,
          },
        ],
      },
    ]);
  });

  it("creates, reads, updates, finds and disables discounts", async () => {
    const discounts = new Map<string, Record<string, unknown>>([
      [
        "dis_active",
        {
          id: "dis_active",
          status: "active",
          name: "Active",
          code: "ACTIVE10",
          type: "percentage",
          percentage: 10,
          duration: "once",
          applies_to_products: ["prod_1"],
        },
      ],
      ["dis_deleted", { id: "dis_deleted", status: "deleted", code: "GONE", type: "percentage" }],
    ]);
    const { fetchMock, calls } = fakeFetch(({ url, method, body }) => {
      if (method === "POST" && url.pathname === "/v1/discounts") {
        const input = body as Record<string, unknown>;
        const record = {
          id: "dis_new",
          status: "active",
          name: input.name,
          code: input.code,
          type: "percentage",
          percentage: input.percentage,
          duration: input.duration,
          duration_in_months: input.duration_in_months ?? null,
          applies_to_products: input.applies_to_products ?? [],
        };
        discounts.set("dis_new", record);
        return jsonResponse({ ...record, write_result: { result: "created" } });
      }
      if (method === "GET" && url.pathname === "/v1/discounts") {
        const id = url.searchParams.get("discount_id");
        const code = url.searchParams.get("discount_code");
        const found = id
          ? discounts.get(id)
          : [...discounts.values()].find(
              (discount) => String(discount.code).toLowerCase() === (code ?? "").toLowerCase(),
            );
        return found ? jsonResponse(found) : jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      if (method === "PATCH" && url.pathname === "/v1/discounts/dis_new") {
        const current = discounts.get("dis_new")!;
        const updated = { ...current, ...(body as object), write_result: { result: "updated" } };
        discounts.set("dis_new", updated);
        return jsonResponse(updated);
      }
      if (method === "DELETE" && url.pathname === "/v1/discounts/dis_new/delete") {
        const current = discounts.get("dis_new")!;
        discounts.set("dis_new", { ...current, status: "deleted" });
        return jsonResponse({ ...current, status: "deleted" });
      }
      if (method === "DELETE" && url.pathname === "/v1/discounts/dis_missing/delete") {
        return jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      return jsonResponse({ status: 404, error: "Not Found" }, 404);
    });
    const client = createCreemClient({
      apiKey: "creem_test_key",
      mode: "sandbox",
      fetch: fetchMock,
    });

    const created = await client.createDiscount({
      name: "Partner 20",
      code: "PARTNER20",
      percentOff: 20,
      duration: "repeating",
      durationInMonths: 3,
      appliesToProducts: ["prod_1", "prod_2"],
      externalId: "partner-1",
    });
    expect(created).toMatchObject({ id: "dis_new", code: "PARTNER20" });
    expect(calls[0]?.body).toEqual({
      name: "Partner 20",
      code: "PARTNER20",
      type: "percentage",
      percentage: 20,
      duration: "repeating",
      duration_in_months: 3,
      applies_to_products: ["prod_1", "prod_2"],
      external_id: "partner-1",
    });
    expect(calls[0]?.headers["content-type"]).toBe("application/json");

    await client.createDiscount({
      name: "Once",
      code: "ONCE10",
      percentOff: 10,
      duration: "once",
      appliesToProducts: [],
    });
    expect(calls[1]?.body).not.toHaveProperty("duration_in_months");
    expect(calls[1]?.body).not.toHaveProperty("applies_to_products");
    expect(calls[1]?.body).not.toHaveProperty("external_id");

    expect(await client.getDiscount("dis_active")).toMatchObject({ code: "ACTIVE10" });
    expect(await client.getDiscount("missing")).toBeNull();
    expect(await client.getDiscountByCode("active10")).toMatchObject({ id: "dis_active" });
    expect(await client.findActiveDiscountByCode("ACTIVE10")).toMatchObject({
      id: "dis_active",
    });
    expect(await client.findActiveDiscountByCode("GONE")).toBeNull();
    expect(await client.findActiveDiscountByCode("missing")).toBeNull();

    const updated = await client.updateDiscount("dis_new", {
      name: "Renamed",
      percentOff: 25,
      duration: "forever",
      durationInMonths: null,
      appliesToProducts: ["prod_1"],
    });
    expect(updated).toMatchObject({ name: "Renamed", percentage: 25 });
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({
      name: "Renamed",
      percentage: 25,
      duration: "forever",
      duration_in_months: null,
      applies_to_products: ["prod_1"],
    });

    const patches = () => calls.filter((call) => call.method === "PATCH").map((call) => call.body);
    await client.disableDiscount("dis_new", new Date("2026-06-01T00:00:00.000Z"));
    expect(patches().at(-1)).toEqual({ expiry_date: "2026-06-01T00:00:00.000Z" });
    await client.enableDiscount("dis_new");
    expect(patches().at(-1)).toEqual({ expiry_date: null });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    // Already-deleted discounts are idempotent.
    await expect(client.deleteDiscount("dis_missing")).resolves.toBeUndefined();
  });

  it("manages webhook endpoints and reads a customer email", async () => {
    let created = 0;
    const { fetchMock, calls } = fakeFetch(({ url, method, body }) => {
      if (method === "GET" && url.pathname === "/v1/webhooks") {
        const page = url.searchParams.get("page_number");
        if (page === "1") {
          return jsonResponse({
            items: [
              { id: "wh_1", url: "https://a.example.com/hook", status: "enabled", events: [] },
            ],
            pagination: { next_page: 2 },
          });
        }
        return jsonResponse({
          items: [
            { id: "wh_2", url: "https://b.example.com/hook", status: "disabled", events: [] },
          ],
          pagination: { next_page: null },
        });
      }
      if (method === "GET" && url.pathname === "/v1/webhooks/wh_1") {
        return jsonResponse({ id: "wh_1", url: "https://a.example.com/hook", status: "enabled" });
      }
      if (method === "GET" && url.pathname === "/v1/webhooks/missing") {
        return jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      if (method === "POST" && url.pathname === "/v1/webhooks") {
        created += 1;
        return jsonResponse({
          id: `wh_new_${created}`,
          url: (body as { url: string }).url,
          status: "enabled",
          events: (body as { events: string[] }).events,
          secret: `whsec_new_${created}`,
        });
      }
      if (method === "PATCH" && url.pathname === "/v1/webhooks/wh_1") {
        return jsonResponse({ id: "wh_1", ...(body as object) });
      }
      if (method === "GET" && url.pathname === "/v1/webhooks/wh_1/secret") {
        return jsonResponse({ secret: "whsec_retrieved" });
      }
      if (method === "GET" && url.pathname === "/v1/webhooks/missing/secret") {
        return jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      if (method === "DELETE" && url.pathname === "/v1/webhooks/wh_1") {
        return jsonResponse({ id: "wh_1" });
      }
      if (method === "DELETE" && url.pathname === "/v1/webhooks/missing") {
        return jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      if (method === "GET" && url.pathname === "/v1/customers") {
        const id = url.searchParams.get("customer_id");
        return id === "cust_1"
          ? jsonResponse({ id, email: "buyer@example.com" })
          : id === "cust_no_email"
            ? jsonResponse({ id, email: null })
            : jsonResponse({ status: 404, error: "Not Found" }, 404);
      }
      return jsonResponse({ status: 404, error: "Not Found" }, 404);
    });
    const client = createCreemClient({
      apiKey: "creem_test_key",
      mode: "sandbox",
      fetch: fetchMock,
    });

    expect((await client.listWebhooks()).map((endpoint) => endpoint.id)).toEqual(["wh_1", "wh_2"]);
    expect(await client.getWebhook("wh_1")).toMatchObject({ id: "wh_1" });
    expect(await client.getWebhook("missing")).toBeNull();

    const createdEndpoint = await client.createWebhook({
      url: "https://rewards.example.com/api/webhooks/billing/creem",
      events: ["checkout.completed"],
    });
    expect(createdEndpoint).toMatchObject({ id: "wh_new_1", secret: "whsec_new_1" });
    expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({
      url: "https://rewards.example.com/api/webhooks/billing/creem",
      name: "betterrewards",
      events: ["checkout.completed"],
    });

    const updated = await client.updateWebhook("wh_1", {
      url: "https://new.example.com/hook",
      name: null,
      status: "disabled",
      events: ["checkout.completed", "refund.created"],
    });
    expect(updated).toMatchObject({ id: "wh_1" });
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({
      url: "https://new.example.com/hook",
      name: null,
      status: "disabled",
      events: ["checkout.completed", "refund.created"],
    });

    expect(await client.getWebhookSecret("wh_1")).toBe("whsec_retrieved");
    expect(await client.getWebhookSecret("missing")).toBeNull();
    await client.deleteWebhook("wh_1");
    await expect(client.deleteWebhook("missing")).resolves.toBeUndefined();

    expect(await client.getCustomerEmail("cust_1")).toBe("buyer@example.com");
    expect(await client.getCustomerEmail("cust_no_email")).toBeNull();
    expect(await client.getCustomerEmail("cust_missing")).toBeNull();
  });
});
