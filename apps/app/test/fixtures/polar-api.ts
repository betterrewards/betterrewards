import type { ProviderMode } from "~/server/provider-config";
import type {
  PolarDiscount,
  PolarProduct,
  PolarWebhookEndpoint,
} from "~/server/billing/providers/polar/client";
import { polarEndpointPayload, polarProductPayload } from "./polar";

// A hand-written fake of the Polar REST API for setup/promotion-code tests: no network, records
// every request and keeps the endpoints/discounts it created. Tests can also stub it globally.

export type PolarApiCall = {
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Headers;
  body: unknown;
};

export type FakePolarApiOptions = {
  apiKey?: string;
  mode?: ProviderMode;
  products?: PolarProduct[];
  failEndpoints?: "auth" | "server" | null;
  failDiscountCreate?: "auth" | null;
};

function json(status: number, body?: unknown): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body ?? {}), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function paginate(items: readonly unknown[], query: URLSearchParams): Response {
  const limit = Math.max(1, Math.min(100, Number(query.get("limit") ?? 10) || 10));
  const page = Math.max(1, Number(query.get("page") ?? 1) || 1);
  const start = (page - 1) * limit;
  return json(200, {
    items: items.slice(start, start + limit),
    pagination: {
      total_count: items.length,
      max_page: Math.max(1, Math.ceil(items.length / limit)),
    },
  });
}

export function createFakePolarApi(options: FakePolarApiOptions = {}) {
  const apiKey = options.apiKey ?? "polar_oat_test_token";
  const mode = options.mode ?? "sandbox";
  const calls: PolarApiCall[] = [];
  let endpoints: PolarWebhookEndpoint[] = [];
  let discounts: PolarDiscount[] = [];
  const products = options.products ?? [polarProductPayload()];
  let endpointSeq = 0;
  let discountSeq = 0;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({
      method,
      url: url.toString(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers,
      body,
    });

    const expectedHost = mode === "sandbox" ? "sandbox-api.polar.sh" : "api.polar.sh";
    if (url.hostname !== expectedHost || headers.get("authorization") !== `Bearer ${apiKey}`) {
      return json(401, { error: "unauthorized", error_description: "Invalid access token" });
    }

    const path = url.pathname.replace(/^\/v1/, "");
    if (method === "GET" && path === "/products/") {
      return paginate(products, url.searchParams);
    }

    if (path === "/webhooks/endpoints" || path.startsWith("/webhooks/endpoints/")) {
      if (options.failEndpoints === "auth") {
        return json(403, { error: "insufficient_scope", error_description: "webhooks:write" });
      }
      if (options.failEndpoints === "server") {
        return json(500, { error: "server_error" });
      }
      if (method === "GET" && path === "/webhooks/endpoints") {
        return paginate(endpoints, url.searchParams);
      }
      if (method === "POST" && path === "/webhooks/endpoints") {
        endpointSeq += 1;
        const payload = isRecord(body) ? body : {};
        const created = polarEndpointPayload({
          id: `ep_polar_${endpointSeq}`,
          url: typeof payload.url === "string" ? payload.url : "",
          events: Array.isArray(payload.events)
            ? payload.events.filter((event): event is string => typeof event === "string")
            : [],
          name: typeof payload.name === "string" ? payload.name : null,
        });
        endpoints = [...endpoints, created];
        return json(201, created);
      }
      if (method === "PATCH" && path.startsWith("/webhooks/endpoints/")) {
        const id = decodeURIComponent(path.slice("/webhooks/endpoints/".length));
        const existing = endpoints.find((endpoint) => endpoint.id === id);
        if (!existing) return json(404, { error: "not_found" });
        const patch = isRecord(body) ? body : {};
        const updated: PolarWebhookEndpoint = {
          ...existing,
          ...(typeof patch.url === "string" ? { url: patch.url } : {}),
          ...(typeof patch.format === "string" ? { format: patch.format } : {}),
          ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
          ...(Array.isArray(patch.events)
            ? {
                events: patch.events.filter((event): event is string => typeof event === "string"),
              }
            : {}),
        };
        endpoints = endpoints.map((endpoint) => (endpoint.id === id ? updated : endpoint));
        return json(200, updated);
      }
      if (method === "DELETE" && path.startsWith("/webhooks/endpoints/")) {
        const id = decodeURIComponent(path.slice("/webhooks/endpoints/".length));
        endpoints = endpoints.filter((endpoint) => endpoint.id !== id);
        return json(204);
      }
    }

    if (path === "/discounts/" || path.startsWith("/discounts/")) {
      if (method === "GET" && path === "/discounts/") {
        return paginate(discounts, url.searchParams);
      }
      if (method === "POST" && path === "/discounts/") {
        if (options.failDiscountCreate === "auth") {
          return json(403, { error: "insufficient_scope" });
        }
        discountSeq += 1;
        const payload = isRecord(body) ? body : {};
        const created: PolarDiscount = {
          id: `disc_polar_${discountSeq}`,
          name: typeof payload.name === "string" ? payload.name : "",
          code: typeof payload.code === "string" ? payload.code : null,
          type: typeof payload.type === "string" ? payload.type : "percentage",
          basis_points: typeof payload.basis_points === "number" ? payload.basis_points : undefined,
          duration: typeof payload.duration === "string" ? payload.duration : undefined,
          duration_in_months:
            typeof payload.duration_in_months === "number" ? payload.duration_in_months : null,
          starts_at: null,
          ends_at: null,
          max_redemptions: null,
          max_redemptions_per_customer: null,
          redemptions_count: 0,
          products: Array.isArray(payload.products)
            ? payload.products
                .filter((id): id is string => typeof id === "string")
                .map((id) => ({ id }))
            : [],
          metadata: isRecord(payload.metadata)
            ? Object.fromEntries(Object.entries(payload.metadata))
            : {},
        };
        discounts = [...discounts, created];
        return json(201, created);
      }
      if (method === "GET" && path.startsWith("/discounts/")) {
        const id = decodeURIComponent(path.slice("/discounts/".length));
        const found = discounts.find((discount) => discount.id === id);
        return found ? json(200, found) : json(404, { error: "not_found" });
      }
      if (method === "PATCH" && path.startsWith("/discounts/")) {
        const id = decodeURIComponent(path.slice("/discounts/".length));
        const existing = discounts.find((discount) => discount.id === id);
        if (!existing) return json(404, { error: "not_found" });
        const patch = isRecord(body) ? body : {};
        const updated: PolarDiscount = {
          ...existing,
          ...(typeof patch.name === "string" ? { name: patch.name } : {}),
          ...(patch.code === null || typeof patch.code === "string" ? { code: patch.code } : {}),
          ...(patch.ends_at === null || typeof patch.ends_at === "string"
            ? { ends_at: patch.ends_at }
            : {}),
          ...(patch.starts_at === null || typeof patch.starts_at === "string"
            ? { starts_at: patch.starts_at }
            : {}),
        };
        discounts = discounts.map((discount) => (discount.id === id ? updated : discount));
        return json(200, updated);
      }
      if (method === "DELETE" && path.startsWith("/discounts/")) {
        const id = decodeURIComponent(path.slice("/discounts/".length));
        const before = discounts.length;
        discounts = discounts.filter((discount) => discount.id !== id);
        return discounts.length < before ? json(204) : json(404, { error: "not_found" });
      }
    }

    return json(404, { error: "not_found", detail: `${method} ${path}` });
  };

  return {
    fetch: fetchImpl,
    calls,
    get endpoints() {
      return endpoints;
    },
    get discounts() {
      return discounts;
    },
    pushDiscount(discount: PolarDiscount) {
      discounts = [...discounts, discount];
    },
    pushEndpoint(endpoint: PolarWebhookEndpoint) {
      endpoints = [...endpoints, endpoint];
    },
  };
}
