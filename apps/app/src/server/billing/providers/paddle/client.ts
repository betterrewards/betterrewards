import type { PaddleSubscription } from "@betterrewards/paddle";
import type { ProviderMode } from "../../../provider-config";

/**
 * Paddle Billing REST client. `fetch` is injected so tests run against a hand-written fake and no
 * network is touched; the app passes the platform fetch.
 *
 * API docs: https://developer.paddle.com/api-reference/about/
 * - Sandbox base https://sandbox-api.paddle.com, live base https://api.paddle.com
 * - Authorization: Bearer <API key>
 * - Lists carry meta.pagination.next / has_more
 * - Errors: { error: { type, code, detail, documentation_url, errors? }, meta: { request_id } }
 */

export const PADDLE_SANDBOX_BASE_URL = "https://sandbox-api.paddle.com";
export const PADDLE_LIVE_BASE_URL = "https://api.paddle.com";

/** Reads the environment from the key's documented prefix; legacy keys have no prefix marker. */
export function paddleModeFromApiKey(apiKey: string): ProviderMode | null {
  const key = apiKey.trim();
  if (key.startsWith("pdl_sdbx_")) return "sandbox";
  if (key.startsWith("pdl_live_")) return "live";
  return null;
}

export class PaddleApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly requestId: string | null;
  readonly documentationUrl: string | null;
  readonly fieldErrors: readonly { field: string; message: string }[];

  constructor(input: {
    status: number;
    code: string;
    detail: string;
    requestId?: string | null;
    documentationUrl?: string | null;
    fieldErrors?: readonly { field: string; message: string }[];
  }) {
    super(`Paddle API error ${input.status} ${input.code}: ${input.detail}`);
    this.name = "PaddleApiError";
    this.status = input.status;
    this.code = input.code;
    this.detail = input.detail;
    this.requestId = input.requestId ?? null;
    this.documentationUrl = input.documentationUrl ?? null;
    this.fieldErrors = input.fieldErrors ?? [];
  }
}

export function isPaddleApiError(error: unknown, code?: string): error is PaddleApiError {
  return error instanceof PaddleApiError && (code === undefined || error.code === code);
}

function isNotFound(error: unknown): boolean {
  return error instanceof PaddleApiError && (error.status === 404 || error.code === "not_found");
}

export type PaddlePrice = {
  id: string;
  product_id?: string;
  name?: string | null;
  description?: string;
  status?: string;
  billing_cycle?: { interval: string; frequency: number } | null;
  unit_price?: { amount: string; currency_code: string };
};

export type PaddleProduct = {
  id: string;
  name: string;
  status?: string;
  prices?: PaddlePrice[];
};

export type PaddleDiscount = {
  id: string;
  status: string;
  description: string;
  enabled_for_checkout: boolean;
  code: string | null;
  type: string;
  mode?: string;
  amount: string;
  currency_code?: string | null;
  recur: boolean;
  maximum_recurring_intervals: number | null;
  usage_limit?: number | null;
  restrict_to: string[] | null;
  expires_at?: string | null;
  times_used?: number;
  custom_data?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
};

export type PaddleNotificationSetting = {
  id: string;
  description: string;
  type: string;
  destination: string;
  active: boolean;
  traffic_source?: string;
  subscribed_events: readonly (string | { name: string })[];
  endpoint_secret_key?: string | null;
};

export type PaddleCustomer = {
  id: string;
  email: string;
  name?: string | null;
  status?: string;
  custom_data?: Record<string, unknown> | null;
};

export type PaddleDiscountInput = {
  description: string;
  amount: string;
  code: string;
  recur: boolean;
  maximumRecurringIntervals?: number | null;
  restrictTo?: readonly string[] | null;
  customData?: Record<string, unknown> | null;
};

export type PaddleDiscountUpdate = {
  status?: "active" | "archived";
  description?: string;
  amount?: string;
  code?: string | null;
  enabledForCheckout?: boolean;
  recur?: boolean;
  maximumRecurringIntervals?: number | null;
  restrictTo?: readonly string[] | null;
  customData?: Record<string, unknown> | null;
};

export type PaddleWebhookEndpointInput = {
  destination: string;
  description: string;
  subscribedEvents: readonly string[];
  trafficSource?: "platform" | "simulation" | "all";
};

export type PaddleWebhookEndpointUpdate = {
  destination?: string;
  description?: string;
  active?: boolean;
  subscribedEvents?: readonly string[];
};

export type PaddleClient = ReturnType<typeof createPaddleClient>;

type QueryValue = string | number | boolean | undefined | null | readonly string[];

type ResponseMeta = {
  request_id?: string;
  pagination?: { next?: string; has_more?: boolean };
};

type ListResponse<T> = { data?: T[]; meta?: ResponseMeta };
type ItemResponse<T> = { data: T; meta?: ResponseMeta };

function buildUrl(baseUrl: string, pathOrUrl: string, query?: Record<string, QueryValue>): string {
  const url = /^https?:\/\//i.test(pathOrUrl)
    ? new URL(pathOrUrl)
    : new URL(pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`, baseUrl);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return url.toString();
}

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

function parseErrorPayload(payload: unknown, status: number): PaddleApiError {
  const record = recordOf(payload);
  const errorRecord = recordOf(record.error);
  const metaRecord = recordOf(record.meta);
  const fieldErrors: { field: string; message: string }[] = [];
  if (Array.isArray(errorRecord.errors)) {
    for (const entry of errorRecord.errors) {
      const item = recordOf(entry);
      if (typeof item.field === "string" && typeof item.message === "string") {
        fieldErrors.push({ field: item.field, message: item.message });
      }
    }
  }
  const code = typeof errorRecord.code === "string" ? errorRecord.code : "request_failed";
  const detail =
    typeof errorRecord.detail === "string"
      ? errorRecord.detail
      : typeof errorRecord.message === "string"
        ? errorRecord.message
        : `Paddle responded with status ${status}`;
  return new PaddleApiError({
    status,
    code,
    detail,
    requestId: typeof metaRecord.request_id === "string" ? metaRecord.request_id : null,
    documentationUrl:
      typeof errorRecord.documentation_url === "string" ? errorRecord.documentation_url : null,
    fieldErrors,
  });
}

export type PaddleClientOptions = {
  apiKey: string;
  mode: ProviderMode;
  fetch?: typeof fetch;
  baseUrl?: string;
};

export function createPaddleClient(options: PaddleClientOptions) {
  const apiKey = options.apiKey.trim();
  const baseUrl =
    options.baseUrl ?? (options.mode === "live" ? PADDLE_LIVE_BASE_URL : PADDLE_SANDBOX_BASE_URL);
  const fetchImpl: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function send(
    method: string,
    url: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      "Paddle-Version": "1",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    };
    const response = await fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      throw parseErrorPayload(payload, response.status);
    }
    if (response.status === 204) return undefined;
    const text = await response.text();
    if (!text) return undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed;
    } catch {
      throw new PaddleApiError({
        status: response.status,
        code: "invalid_response",
        detail: "Paddle returned a response that is not valid JSON",
      });
    }
  }

  async function request<T>(
    method: string,
    path: string,
    input: { query?: Record<string, QueryValue>; body?: Record<string, unknown> } = {},
  ): Promise<T> {
    const result = await send(method, buildUrl(baseUrl, path, input.query), input.body);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- callers name the documented Paddle response shape
    return result as T;
  }

  async function paginate<T>(path: string, query?: Record<string, QueryValue>): Promise<T[]> {
    const results: T[] = [];
    let url: string | null = buildUrl(baseUrl, path, query);
    const seen = new Set<string>();
    while (url && !seen.has(url) && seen.size < 1_000) {
      seen.add(url);
      const response: ListResponse<T> = await request<ListResponse<T>>("GET", url);
      results.push(...(response.data ?? []));
      const pagination: ResponseMeta["pagination"] = response.meta?.pagination;
      url =
        pagination?.has_more === false
          ? null
          : pagination?.next && pagination.next !== url
            ? pagination.next
            : null;
    }
    return results;
  }

  return {
    mode: options.mode,
    baseUrl,

    async verifyCredentials(): Promise<{ ok: true; mode: ProviderMode }> {
      await request<{ data?: unknown[] }>("GET", "/event-types");
      return { ok: true, mode: options.mode };
    },

    async listProducts(): Promise<PaddleProduct[]> {
      return paginate<PaddleProduct>("/products", {
        include: "prices",
        status: "active,archived",
        per_page: 200,
      });
    },

    async createDiscount(input: PaddleDiscountInput): Promise<PaddleDiscount> {
      const body: Record<string, unknown> = {
        description: input.description,
        enabled_for_checkout: true,
        type: "percentage",
        amount: input.amount,
        code: input.code,
        recur: input.recur,
      };
      if (input.recur && input.maximumRecurringIntervals !== undefined) {
        body.maximum_recurring_intervals = input.maximumRecurringIntervals;
      }
      if (input.restrictTo && input.restrictTo.length > 0) {
        body.restrict_to = [...input.restrictTo];
      }
      if (input.customData && Object.keys(input.customData).length > 0) {
        body.custom_data = input.customData;
      }
      const response = await request<ItemResponse<PaddleDiscount>>("POST", "/discounts", { body });
      return response.data;
    },

    async updateDiscount(id: string, input: PaddleDiscountUpdate): Promise<PaddleDiscount> {
      const body: Record<string, unknown> = {};
      if (input.status !== undefined) body.status = input.status;
      if (input.description !== undefined) body.description = input.description;
      if (input.amount !== undefined) body.amount = input.amount;
      if (input.code !== undefined) body.code = input.code;
      if (input.enabledForCheckout !== undefined) {
        body.enabled_for_checkout = input.enabledForCheckout;
      }
      if (input.recur !== undefined) body.recur = input.recur;
      if (input.maximumRecurringIntervals !== undefined) {
        body.maximum_recurring_intervals = input.maximumRecurringIntervals;
      }
      if (input.restrictTo !== undefined) {
        body.restrict_to = input.restrictTo === null ? null : [...input.restrictTo];
      }
      if (input.customData !== undefined) body.custom_data = input.customData;
      const response = await request<ItemResponse<PaddleDiscount>>(
        "PATCH",
        `/discounts/${encodeURIComponent(id)}`,
        { body },
      );
      return response.data;
    },

    async getDiscount(id: string): Promise<PaddleDiscount | null> {
      try {
        const response = await request<ItemResponse<PaddleDiscount>>(
          "GET",
          `/discounts/${encodeURIComponent(id)}`,
        );
        return response.data;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async findDiscountByCode(code: string): Promise<PaddleDiscount | null> {
      const wanted = code.trim();
      if (!wanted) return null;
      const discounts = await paginate<PaddleDiscount>("/discounts", {
        code: wanted,
        status: "active,archived",
        per_page: 200,
      });
      return (
        discounts.find((discount) => discount.code?.toLowerCase() === wanted.toLowerCase()) ?? null
      );
    },

    async findActiveDiscountByCode(code: string): Promise<PaddleDiscount | null> {
      const wanted = code.trim();
      if (!wanted) return null;
      const discounts = await paginate<PaddleDiscount>("/discounts", {
        code: wanted,
        status: "active",
        per_page: 200,
      });
      return (
        discounts.find(
          (discount) =>
            discount.code?.toLowerCase() === wanted.toLowerCase() && discount.status === "active",
        ) ?? null
      );
    },

    async createWebhookEndpoint(
      input: PaddleWebhookEndpointInput,
    ): Promise<PaddleNotificationSetting> {
      const body: Record<string, unknown> = {
        description: input.description,
        type: "url",
        destination: input.destination,
        subscribed_events: [...input.subscribedEvents],
      };
      if (input.trafficSource) body.traffic_source = input.trafficSource;
      const response = await request<ItemResponse<PaddleNotificationSetting>>(
        "POST",
        "/notification-settings",
        { body },
      );
      return response.data;
    },

    async updateWebhookEndpoint(
      id: string,
      input: PaddleWebhookEndpointUpdate,
    ): Promise<PaddleNotificationSetting> {
      const body: Record<string, unknown> = {};
      if (input.destination !== undefined) body.destination = input.destination;
      if (input.description !== undefined) body.description = input.description;
      if (input.active !== undefined) body.active = input.active;
      if (input.subscribedEvents !== undefined) {
        body.subscribed_events = [...input.subscribedEvents];
      }
      const response = await request<ItemResponse<PaddleNotificationSetting>>(
        "PATCH",
        `/notification-settings/${encodeURIComponent(id)}`,
        { body },
      );
      return response.data;
    },

    async getWebhookEndpoint(id: string): Promise<PaddleNotificationSetting | null> {
      try {
        const response = await request<ItemResponse<PaddleNotificationSetting>>(
          "GET",
          `/notification-settings/${encodeURIComponent(id)}`,
        );
        return response.data;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async listWebhookEndpoints(): Promise<PaddleNotificationSetting[]> {
      return paginate<PaddleNotificationSetting>("/notification-settings", { per_page: 200 });
    },

    async deleteWebhookEndpoint(id: string): Promise<void> {
      await request<void>("DELETE", `/notification-settings/${encodeURIComponent(id)}`);
    },

    async getCustomer(id: string): Promise<PaddleCustomer | null> {
      try {
        const response = await request<ItemResponse<PaddleCustomer>>(
          "GET",
          `/customers/${encodeURIComponent(id)}`,
        );
        return response.data;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async getSubscription(id: string): Promise<PaddleSubscription | null> {
      try {
        const response = await request<ItemResponse<PaddleSubscription>>(
          "GET",
          `/subscriptions/${encodeURIComponent(id)}`,
        );
        return response.data;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
  };
}

/** Event names from a notification setting response (objects in API responses, strings on input). */
export function paddleSubscribedEventNames(
  setting: Pick<PaddleNotificationSetting, "subscribed_events">,
): string[] {
  return setting.subscribed_events.map((event) => (typeof event === "string" ? event : event.name));
}
