import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPolarClient,
  detectPolarMode,
  isPolarAuthError,
  isPolarDiscountActive,
  POLAR_API_BASE_URL,
  PolarApiError,
  polarProductsToWebCatalog,
  type PolarDiscount,
  type PolarProduct,
} from "~/server/billing/providers/polar/client";
import { polarDiscountPayload, polarProductPayload } from "../fixtures/polar";

type Call = { url: string; init: RequestInit };

function bodyOf(call: Call | undefined): unknown {
  const body = call?.init.body;
  return typeof body === "string" ? (JSON.parse(body) as unknown) : null;
}

function response(body?: unknown, status = 200): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(body === undefined ? "" : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl: typeof fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    calls.push({ url: raw, init });
    return handler(url, init);
  };
  return { impl, calls };
}

describe("Polar API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends auth and version headers to the base URL of its mode", async () => {
    const { impl, calls } = fakeFetch(() => response({ items: [], pagination: {} }));
    const client = createPolarClient({ apiKey: "polar_oat_secret", mode: "sandbox", fetch: impl });
    expect(client.baseUrl).toBe(POLAR_API_BASE_URL.sandbox);
    await expect(client.verifyCredentials()).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://sandbox-api.polar.sh/v1/products/?page=1&limit=1");
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer polar_oat_secret");
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("polar-version")).toBe("2026-10");
    expect(headers.get("content-type")).toBeNull();
    expect(calls[0]?.init.method).toBe("GET");

    const live = createPolarClient({ apiKey: "k", mode: "live", fetch: impl });
    expect(live.baseUrl).toBe("https://api.polar.sh/v1");
  });

  it("wraps API errors without leaking the token and parses Polar error bodies", async () => {
    const token = "polar_oat_super_secret";
    const cases: Array<{ status: number; body: string; code: string | null; message: string }> = [
      {
        status: 401,
        body: JSON.stringify({ error: "unauthorized", error_description: "Bad token" }),
        code: "unauthorized",
        message: "Bad token",
      },
      {
        status: 422,
        body: JSON.stringify({ detail: "Invalid code" }),
        code: null,
        message: "Invalid code",
      },
      {
        status: 400,
        body: JSON.stringify({ code: "bad", message: "Bad request" }),
        code: "bad",
        message: "Bad request",
      },
      {
        status: 403,
        body: JSON.stringify({ error: "forbidden" }),
        code: "forbidden",
        message: "Polar API request failed (403 forbidden)",
      },
      { status: 500, body: "plain error", code: null, message: "Polar API request failed (500)" },
    ];
    for (const item of cases) {
      const { impl } = fakeFetch(() => new Response(item.body, { status: item.status }));
      const client = createPolarClient({ apiKey: token, mode: "sandbox", fetch: impl });
      const error = await client.verifyCredentials().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PolarApiError);
      expect(error).toMatchObject({ status: item.status, code: item.code, message: item.message });
      expect(error instanceof Error ? error.message : "").not.toContain(token);
    }
  });

  it("paginates through items using pagination.max_page and stops on an empty page", async () => {
    const pages: Record<string, unknown> = {
      "1": { items: [{ id: "p1" }], pagination: { total_count: 2, max_page: 2 } },
      "2": { items: [{ id: "p2" }], pagination: { total_count: 2, max_page: 2 } },
    };
    const { impl, calls } = fakeFetch((url) => response(pages[url.searchParams.get("page") ?? ""]));
    const client = createPolarClient({ apiKey: "k", mode: "sandbox", fetch: impl });
    await expect(client.listProducts()).resolves.toEqual([{ id: "p1" }, { id: "p2" }]);
    expect(calls.map((call) => new URL(call.url).searchParams.get("page"))).toEqual(["1", "2"]);
    expect(calls.map((call) => new URL(call.url).searchParams.get("limit"))).toEqual([
      "100",
      "100",
    ]);

    const empty = fakeFetch(() =>
      response({ items: [], pagination: { max_page: 3 }, max_page: 3 }),
    );
    const emptyClient = createPolarClient({ apiKey: "k", mode: "sandbox", fetch: empty.impl });
    await expect(emptyClient.listProducts()).resolves.toEqual([]);
    expect(empty.calls).toHaveLength(1);

    const missingPagination = fakeFetch(() => response({}));
    const missingClient = createPolarClient({
      apiKey: "k",
      mode: "sandbox",
      fetch: missingPagination.impl,
    });
    await expect(missingClient.listProducts()).resolves.toEqual([]);
  });

  it("maps products and prices into the shared catalog shape", async () => {
    const products: PolarProduct[] = [
      polarProductPayload({
        prices: [
          {
            id: "price_fixed",
            amount_type: "fixed",
            price_amount: 2500,
            price_currency: "USD",
            is_archived: false,
          },
          {
            id: "price_custom",
            amount_type: "custom",
            price_currency: "eur",
            is_archived: true,
          },
        ],
      }),
      {
        id: "prod_onetime",
        name: "One-time",
        recurring_interval: null,
        recurring_interval_count: null,
      },
      {
        id: "prod_archived",
        name: "Archived",
        is_archived: true,
        prices: [
          {
            id: "price_archived",
            amount_type: "fixed",
            price_amount: 100,
            price_currency: "jpy",
            is_archived: false,
          },
        ],
      },
    ];
    const { impl } = fakeFetch(() => response({ items: products, pagination: { max_page: 1 } }));
    const client = createPolarClient({ apiKey: "k", mode: "sandbox", fetch: impl });
    const catalog = await client.listCatalog();
    expect(catalog).toEqual([
      {
        id: "prod_polar_pro",
        name: "Polar Pro",
        active: true,
        prices: [
          {
            id: "price_fixed",
            currency: "usd",
            unitAmount: 2500,
            interval: "month",
            intervalCount: 1,
            active: true,
          },
          {
            id: "price_custom",
            currency: "eur",
            unitAmount: null,
            interval: "month",
            intervalCount: 1,
            active: false,
          },
        ],
      },
      {
        id: "prod_onetime",
        name: "One-time",
        active: true,
        prices: [],
      },
      {
        id: "prod_archived",
        name: "Archived",
        active: false,
        prices: [
          {
            id: "price_archived",
            currency: "jpy",
            unitAmount: 100,
            interval: null,
            intervalCount: null,
            active: true,
          },
        ],
      },
    ]);
    expect(polarProductsToWebCatalog([{ id: "p", name: "P" }])[0]?.prices).toEqual([]);
  });

  it("creates, gets, updates, disables and deletes discounts with the documented bodies", async () => {
    const now = new Date("2026-06-10T08:00:00.000Z");
    const { impl, calls } = fakeFetch((url, init) => {
      const method = (init.method ?? "GET").toUpperCase();
      if (method === "POST") return response(polarDiscountPayload({ id: "disc_new" }), 201);
      if (method === "GET") return response(polarDiscountPayload({ id: "disc_1" }));
      if (method === "PATCH")
        return response(polarDiscountPayload({ id: "disc_1", ends_at: null }));
      return response(undefined, 204);
    });
    const client = createPolarClient({
      apiKey: "k",
      mode: "sandbox",
      fetch: impl,
      now: () => now,
    });
    const created = await client.createDiscount({
      name: "Launch",
      type: "percentage",
      basis_points: 2000,
      duration: "repeating",
      duration_in_months: 3,
      code: "LAUNCH20",
      products: ["prod_1"],
      metadata: { betterrewards_partner_id: "ptr_1" },
    });
    expect(created.id).toBe("disc_new");
    expect(calls[0]).toMatchObject({
      url: "https://sandbox-api.polar.sh/v1/discounts/",
      init: { method: "POST" },
    });
    expect(bodyOf(calls[0])).toEqual({
      name: "Launch",
      type: "percentage",
      basis_points: 2000,
      duration: "repeating",
      duration_in_months: 3,
      code: "LAUNCH20",
      products: ["prod_1"],
      metadata: { betterrewards_partner_id: "ptr_1" },
    });

    expect(await client.getDiscount("disc_1")).toMatchObject({ id: "disc_1" });
    expect(await client.updateDiscount("disc_1", { name: "Renamed" })).toMatchObject({
      id: "disc_1",
    });
    expect(bodyOf(calls[2])).toEqual({ name: "Renamed" });
    expect(calls[2]?.init.method).toBe("PATCH");

    await client.setDiscountActive("disc_1", false);
    expect(bodyOf(calls[3])).toEqual({ ends_at: now.toISOString() });
    await client.setDiscountActive("disc_1", true);
    expect(bodyOf(calls[4])).toEqual({ ends_at: null });

    await client.deleteDiscount("disc_1");
    expect(calls[5]).toMatchObject({
      url: "https://sandbox-api.polar.sh/v1/discounts/disc_1",
      init: { method: "DELETE" },
    });
  });

  it("returns null for a missing discount and ignores 404 on delete", async () => {
    const { impl } = fakeFetch(() => response({ error: "not_found" }, 404));
    const client = createPolarClient({ apiKey: "k", mode: "sandbox", fetch: impl });
    await expect(client.getDiscount("missing")).resolves.toBeNull();
    await expect(client.deleteDiscount("missing")).resolves.toBeUndefined();
  });

  it("finds active discounts by code across pages and applies the redemption window", async () => {
    const now = new Date("2026-06-10T08:00:00.000Z");
    const discounts: PolarDiscount[] = [
      polarDiscountPayload({ id: "d1", code: "OTHER", ends_at: null }),
      polarDiscountPayload({
        id: "d2",
        code: "Save20",
        starts_at: "2026-01-01T00:00:00.000Z",
        ends_at: "2026-12-31T00:00:00.000Z",
      }),
      polarDiscountPayload({ id: "d3", code: "EXPIRED", ends_at: "2026-01-01T00:00:00.000Z" }),
    ];
    const { impl, calls } = fakeFetch((url) => {
      const page = url.searchParams.get("page");
      return response({
        items: page === "1" ? discounts.slice(0, 1) : discounts.slice(1),
        pagination: { total_count: 3, max_page: 2 },
      });
    });
    const client = createPolarClient({
      apiKey: "k",
      mode: "sandbox",
      fetch: impl,
      now: () => now,
    });
    await expect(client.findActiveDiscountByCode("  save20 ")).resolves.toMatchObject({
      id: "d2",
    });
    expect(calls.map((call) => new URL(call.url).searchParams.get("page"))).toEqual(["1", "2"]);
    await expect(client.findActiveDiscountByCode("expired")).resolves.toBeNull();
    await expect(client.findActiveDiscountByCode("   ")).resolves.toBeNull();
    expect(calls).toHaveLength(4);

    expect(isPolarDiscountActive(polarDiscountPayload({ code: null }), now)).toBe(false);
    expect(
      isPolarDiscountActive(polarDiscountPayload({ starts_at: "2026-07-01T00:00:00.000Z" }), now),
    ).toBe(false);
    expect(isPolarDiscountActive(polarDiscountPayload({ ends_at: now.toISOString() }), now)).toBe(
      false,
    );
    expect(
      isPolarDiscountActive(
        polarDiscountPayload({ max_redemptions: 2, redemptions_count: 2 }),
        now,
      ),
    ).toBe(false);
    expect(
      isPolarDiscountActive(
        polarDiscountPayload({ max_redemptions: 2, redemptions_count: 1 }),
        now,
      ),
    ).toBe(true);
    expect(isPolarDiscountActive(polarDiscountPayload(), now)).toBe(true);
  });

  it("creates, lists, updates and deletes webhook endpoints", async () => {
    const endpoint = {
      id: "ep_1",
      url: "https://rewards.example.com/api/webhooks/billing/polar",
      secret: "whsec_abc",
      events: ["order.paid"],
      enabled: true,
    };
    const { impl, calls } = fakeFetch((url, init) => {
      const method = (init.method ?? "GET").toUpperCase();
      if (method === "GET") return response({ items: [endpoint], pagination: { max_page: 1 } });
      if (method === "POST") return response({ ...endpoint, id: "ep_2" }, 201);
      if (method === "PATCH")
        return response({ ...endpoint, enabled: true, events: ["order.paid", "refund.created"] });
      return response(undefined, 204);
    });
    const client = createPolarClient({ apiKey: "k", mode: "sandbox", fetch: impl });
    await expect(client.listWebhookEndpoints()).resolves.toEqual([endpoint]);
    await expect(
      client.createWebhookEndpoint({
        url: endpoint.url,
        events: ["order.paid"],
        name: "betterrewards",
      }),
    ).resolves.toMatchObject({ id: "ep_2" });
    expect(bodyOf(calls[1])).toEqual({
      url: endpoint.url,
      format: "raw",
      api_version: "2026-10",
      events: ["order.paid"],
      name: "betterrewards",
    });
    await expect(
      client.updateWebhookEndpoint("ep_1", {
        enabled: true,
        events: ["order.paid", "refund.created"],
      }),
    ).resolves.toMatchObject({ id: "ep_1" });
    expect(calls[2]?.init.method).toBe("PATCH");
    await client.deleteWebhookEndpoint("ep_1");
    expect(calls[3]?.init.method).toBe("DELETE");

    const withDefaults = fakeFetch(() => response({ id: "ep_3", events: [], url: "u" }, 201));
    const defaultClient = createPolarClient({
      apiKey: "k",
      mode: "live",
      fetch: withDefaults.impl,
    });
    await defaultClient.createWebhookEndpoint({ url: "https://x.example/hook", events: [] });
    expect(bodyOf(withDefaults.calls[0])).toEqual({
      url: "https://x.example/hook",
      format: "raw",
      api_version: "2026-10",
      events: [],
    });

    const missing = fakeFetch(() => response({ error: "not_found" }, 404));
    const missingClient = createPolarClient({ apiKey: "k", mode: "sandbox", fetch: missing.impl });
    await expect(missingClient.deleteWebhookEndpoint("gone")).resolves.toBeUndefined();
  });

  it("detects the environment that accepts the token", async () => {
    const makeFetch = (accepted: ("sandbox" | "live")[]) =>
      fakeFetch((url) => {
        const acceptedHost = accepted.includes("sandbox")
          ? "sandbox-api.polar.sh"
          : accepted.includes("live")
            ? "api.polar.sh"
            : null;
        return url.hostname === acceptedHost
          ? response({ items: [], pagination: {} })
          : response({ error: "unauthorized" }, 401);
      });

    const sandboxFirst = makeFetch(["sandbox"]);
    await expect(detectPolarMode({ apiKey: "k", fetch: sandboxFirst.impl })).resolves.toBe(
      "sandbox",
    );
    expect(sandboxFirst.calls).toHaveLength(1);

    const liveOnly = makeFetch(["live"]);
    await expect(
      detectPolarMode({ apiKey: "k", preferredMode: "sandbox", fetch: liveOnly.impl }),
    ).resolves.toBe("live");
    expect(liveOnly.calls.map((call) => new URL(call.url).hostname)).toEqual([
      "sandbox-api.polar.sh",
      "api.polar.sh",
    ]);

    const preferredLive = makeFetch(["live"]);
    await expect(
      detectPolarMode({ apiKey: "k", preferredMode: "live", fetch: preferredLive.impl }),
    ).resolves.toBe("live");
    expect(preferredLive.calls).toHaveLength(1);

    const none = makeFetch([]);
    const error = await detectPolarMode({ apiKey: "k", fetch: none.impl }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ status: 401, code: "invalid_token" });
    expect(isPolarAuthError(error)).toBe(true);
    expect(isPolarAuthError(new Error("x"))).toBe(false);

    const broken = fakeFetch(() => {
      throw new TypeError("network down");
    });
    await expect(detectPolarMode({ apiKey: "k", fetch: broken.impl })).rejects.toThrow(
      "network down",
    );

    const serverError = fakeFetch(() => response({ error: "server_error" }, 500));
    await expect(detectPolarMode({ apiKey: "k", fetch: serverError.impl })).rejects.toMatchObject({
      status: 500,
    });
  });
});
