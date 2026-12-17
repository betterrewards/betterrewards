import { describe, expect, it } from "vitest";
import {
  createPaddleClient,
  isPaddleApiError,
  PADDLE_LIVE_BASE_URL,
  PADDLE_SANDBOX_BASE_URL,
  paddleModeFromApiKey,
  paddleSubscribedEventNames,
  PaddleApiError,
} from "~/server/billing/providers/paddle/client";

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

function fakeFetch(handler: (call: Call) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const raw = request.method === "GET" ? "" : await request.text();
    const call: Call = {
      url: request.url,
      method: request.method,
      headers,
      body: raw ? JSON.parse(raw) : null,
    };
    calls.push(call);
    return handler(call);
  };
  return { fetch: fetchImpl, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const KEY = "pdl_sdbx_apikey_fixture_000000";

describe("Paddle API client", () => {
  it("detects mode from the key prefix", () => {
    expect(paddleModeFromApiKey("pdl_sdbx_apikey_x")).toBe("sandbox");
    expect(paddleModeFromApiKey("pdl_live_apikey_x")).toBe("live");
    expect(paddleModeFromApiKey("legacyrandomkey")).toBeNull();
  });

  it("verifies credentials against the sandbox and live base URLs with Bearer auth", async () => {
    const calls: { url: string; headers: Record<string, string>; method: string }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? "GET",
        headers: Object.fromEntries(headers.entries()),
      });
      return json(200, { data: [], meta: { request_id: "req_1" } });
    }) as typeof fetch;
    const sandbox = createPaddleClient({ apiKey: KEY, mode: "sandbox", fetch: fetchImpl });
    expect(await sandbox.verifyCredentials()).toEqual({ ok: true, mode: "sandbox" });
    expect(calls[0]).toMatchObject({
      url: `${PADDLE_SANDBOX_BASE_URL}/event-types`,
      method: "GET",
      headers: {
        authorization: `Bearer ${KEY}`,
        accept: "application/json",
        "paddle-version": "1",
      },
    });
    const live = createPaddleClient({
      apiKey: "pdl_live_apikey_fixture",
      mode: "live",
      fetch: fetchImpl,
    });
    expect(await live.verifyCredentials()).toEqual({ ok: true, mode: "live" });
    expect(calls[1]?.url).toBe(`${PADDLE_LIVE_BASE_URL}/event-types`);
  });

  it("follows meta.pagination.next and keeps auth on later pages", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.url.includes("after=pro_2")) {
        return json(200, {
          data: [{ id: "pro_2", name: "Second", status: "active", prices: [] }],
          meta: { pagination: { has_more: false, next: "" } },
        });
      }
      return json(200, {
        data: [{ id: "pro_1", name: "First", status: "active", prices: [] }],
        meta: {
          pagination: {
            has_more: true,
            next: `${PADDLE_SANDBOX_BASE_URL}/products?after=pro_2&per_page=200`,
          },
        },
      });
    });
    const client = createPaddleClient({ apiKey: KEY, mode: "sandbox", fetch });
    const products = await client.listProducts();
    expect(products.map((product) => product.id)).toEqual(["pro_1", "pro_2"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(
      `${PADDLE_SANDBOX_BASE_URL}/products?include=prices&status=active%2Carchived&per_page=200`,
    );
    expect(calls[1]?.url).toBe(`${PADDLE_SANDBOX_BASE_URL}/products?after=pro_2&per_page=200`);
    expect(calls[1]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("throws typed PaddleApiError with code, request id and field errors", async () => {
    const { fetch } = fakeFetch((call) => {
      if (call.url.endsWith("/bad-json")) {
        return new Response("not json", { status: 200 });
      }
      return json(403, {
        error: {
          type: "request_error",
          code: "invalid_token",
          detail: "Invalid or revoked API key.",
          documentation_url: "https://developer.paddle.com/errors/shared/invalid_token",
          errors: [{ field: "code", message: "must be alphanumeric" }],
        },
        meta: { request_id: "req_42" },
      });
    });
    const client = createPaddleClient({ apiKey: KEY, mode: "sandbox", fetch });
    let caught: unknown;
    try {
      await client.verifyCredentials();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PaddleApiError);
    expect(isPaddleApiError(caught, "invalid_token")).toBe(true);
    expect(caught).toMatchObject({
      status: 403,
      code: "invalid_token",
      detail: "Invalid or revoked API key.",
      requestId: "req_42",
      documentationUrl: "https://developer.paddle.com/errors/shared/invalid_token",
      fieldErrors: [{ field: "code", message: "must be alphanumeric" }],
    });
    expect(isPaddleApiError(caught, "other")).toBe(false);
    expect(isPaddleApiError(new Error("x"))).toBe(false);
  });

  it("creates, lists, updates, finds and disables discounts", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.method === "POST") {
        const body = call.body as Record<string, unknown>;
        return json(201, {
          data: {
            id: "dsc_1",
            status: "active",
            description: body.description,
            enabled_for_checkout: true,
            code: body.code,
            type: "percentage",
            amount: body.amount,
            recur: body.recur,
            maximum_recurring_intervals: body.maximum_recurring_intervals ?? null,
            restrict_to: body.restrict_to ?? null,
          },
        });
      }
      if (call.method === "PATCH") {
        return json(200, { data: { id: "dsc_1", status: "archived" } });
      }
      if (call.url.includes("/discounts/dsc_missing")) {
        return json(404, {
          error: { type: "request_error", code: "not_found", detail: "Discount not found" },
          meta: { request_id: "req_404" },
        });
      }
      if (call.method === "GET" && call.url.includes("/discounts/dsc_1")) {
        return json(200, { data: { id: "dsc_1", status: "active", code: "SAVE10" } });
      }
      if (call.url.includes("code=save10")) {
        return json(200, {
          data: [
            { id: "dsc_other", status: "active", code: "OTHER" },
            { id: "dsc_1", status: "active", code: "save10" },
          ],
          meta: { pagination: { has_more: false, next: "" } },
        });
      }
      return json(200, { data: [], meta: { pagination: { has_more: false, next: "" } } });
    });
    const client = createPaddleClient({ apiKey: KEY, mode: "sandbox", fetch });
    const created = await client.createDiscount({
      description: "Program discount",
      amount: "15",
      code: "SAVE10",
      recur: true,
      maximumRecurringIntervals: 3,
      restrictTo: ["pro_1"],
      customData: { source: "betterrewards" },
    });
    expect(created.id).toBe("dsc_1");
    expect(calls[0]).toMatchObject({
      url: `${PADDLE_SANDBOX_BASE_URL}/discounts`,
      method: "POST",
      body: {
        description: "Program discount",
        enabled_for_checkout: true,
        type: "percentage",
        amount: "15",
        code: "SAVE10",
        recur: true,
        maximum_recurring_intervals: 3,
        restrict_to: ["pro_1"],
        custom_data: { source: "betterrewards" },
      },
    });
    await client.createDiscount({
      description: "Once",
      amount: "5",
      code: "ONCE",
      recur: false,
      restrictTo: [],
    });
    expect(calls[1]?.body).not.toHaveProperty("maximum_recurring_intervals");
    expect(calls[1]?.body).not.toHaveProperty("restrict_to");
    const disabled = await client.updateDiscount("dsc_1", { status: "archived" });
    expect(disabled).toMatchObject({ status: "archived" });
    expect(calls[2]?.method).toBe("PATCH");
    expect(calls[2]?.body).toEqual({ status: "archived" });
    expect(await client.getDiscount("dsc_missing")).toBeNull();
    expect(await client.getDiscount("dsc_1")).toMatchObject({ id: "dsc_1" });
    expect(await client.findDiscountByCode("save10")).toMatchObject({ id: "dsc_1" });
    expect(await client.findActiveDiscountByCode("save10")).toMatchObject({ id: "dsc_1" });
    expect(await client.findDiscountByCode("  ")).toBeNull();
  });

  it("creates, updates, lists and deletes notification settings", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.url.includes("/notification-settings/missing")) {
        return json(404, {
          error: { type: "request_error", code: "not_found", detail: "Not found" },
          meta: { request_id: "req_404" },
        });
      }
      if (call.method === "POST") {
        const body = call.body as Record<string, unknown>;
        return json(201, {
          data: {
            id: "ntfset_1",
            description: body.description,
            type: "url",
            destination: body.destination,
            active: true,
            subscribed_events: (body.subscribed_events as string[]).map((name) => ({ name })),
            endpoint_secret_key: "pdl_ntfset_1_secret",
          },
        });
      }
      if (call.method === "PATCH") {
        return json(200, {
          data: {
            id: "ntfset_1",
            destination: (call.body as Record<string, unknown>).destination,
            active: true,
            subscribed_events: [{ name: "transaction.completed" }],
            endpoint_secret_key: "pdl_ntfset_1_secret",
          },
        });
      }
      if (call.method === "DELETE") return new Response(null, { status: 204 });
      if (call.method === "GET" && call.url.endsWith("/notification-settings/ntfset_1")) {
        return json(200, {
          data: {
            id: "ntfset_1",
            description: "Paddle",
            type: "url",
            destination: "https://rewards.example.com/api/webhooks/billing/paddle",
            active: true,
            subscribed_events: [{ name: "transaction.completed" }],
            endpoint_secret_key: "pdl_ntfset_1_secret",
          },
        });
      }
      return json(200, {
        data: [
          {
            id: "ntfset_1",
            description: "Paddle",
            type: "url",
            destination: "https://rewards.example.com/api/webhooks/billing/paddle",
            active: true,
            subscribed_events: [{ name: "transaction.completed" }],
            endpoint_secret_key: "pdl_ntfset_1_secret",
          },
        ],
        meta: { pagination: { has_more: false, next: "" } },
      });
    });
    const client = createPaddleClient({ apiKey: KEY, mode: "sandbox", fetch });
    const created = await client.createWebhookEndpoint({
      destination: "https://rewards.example.com/api/webhooks/billing/paddle",
      description: "Paddle",
      subscribedEvents: ["transaction.completed", "adjustment.created"],
    });
    expect(created.endpoint_secret_key).toBe("pdl_ntfset_1_secret");
    expect(calls[0]?.body).toEqual({
      description: "Paddle",
      type: "url",
      destination: "https://rewards.example.com/api/webhooks/billing/paddle",
      subscribed_events: ["transaction.completed", "adjustment.created"],
    });
    const updated = await client.updateWebhookEndpoint("ntfset_1", {
      destination: "https://new.example.com/hook",
      active: true,
      subscribedEvents: ["transaction.completed"],
    });
    expect(updated.destination).toBe("https://new.example.com/hook");
    expect(calls[1]?.method).toBe("PATCH");
    expect(await client.getWebhookEndpoint("missing")).toBeNull();
    expect(await client.getWebhookEndpoint("ntfset_1")).toMatchObject({ id: "ntfset_1" });
    expect(await client.listWebhookEndpoints()).toHaveLength(1);
    await expect(client.deleteWebhookEndpoint("ntfset_1")).resolves.toBeUndefined();
    expect(calls.at(-1)?.method).toBe("DELETE");
    expect(paddleSubscribedEventNames(updated)).toEqual(["transaction.completed"]);
    expect(paddleSubscribedEventNames({ subscribed_events: ["a", { name: "b" }] })).toEqual([
      "a",
      "b",
    ]);
  });

  it("returns null for missing customers and subscriptions", async () => {
    const { fetch } = fakeFetch(() =>
      json(404, {
        error: { type: "request_error", code: "not_found", detail: "Not found" },
        meta: { request_id: "req_404" },
      }),
    );
    const client = createPaddleClient({ apiKey: KEY, mode: "sandbox", fetch });
    expect(await client.getCustomer("ctm_missing")).toBeNull();
    expect(await client.getSubscription("sub_missing")).toBeNull();
  });
});
