import type { WebCatalogProduct } from "../../web/catalog";
import type { ProviderMode } from "../../../provider-config";

/**
 * Creem REST client. No SDK: a small typed wrapper over `fetch` with the base URL chosen by
 * mode (`https://test-api.creem.io/v1` for sandbox, `https://api.creem.io/v1` for live) and the
 * API key in `x-api-key`. Tests inject a fake fetch; nothing here touches secrets beyond the
 * request header.
 */

export type CreemMode = ProviderMode;

export const CREEM_API_BASE: Record<CreemMode, string> = {
  sandbox: "https://test-api.creem.io/v1",
  live: "https://api.creem.io/v1",
};

/**
 * `creem_test_` keys belong to the sandbox (documented). // Unverified: the live key prefix
 * `creem_live_` comes from ecosystem docs rather than docs.creem.io; other `creem_` values fall
 * back to the saved mode and are verified by Test connection.
 */
export function creemModeFromKey(apiKey: string): CreemMode | null {
  const key = apiKey.trim();
  if (key.startsWith("creem_test_")) return "sandbox";
  if (key.startsWith("creem_live_")) return "live";
  return null;
}

export class CreemApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "CreemApiError";
    this.status = status;
    this.code = code;
  }
}

export type CreemFetch = typeof fetch;

export type CreemPagination = {
  total_records?: number;
  total_pages?: number;
  current_page?: number;
  next_page?: number | null;
  prev_page?: number | null;
};

export type CreemProductRecord = {
  id: string;
  name?: string;
  description?: string;
  price?: number;
  currency?: string;
  billing_type?: "recurring" | "onetime";
  billing_period?: string;
  recurring_interval?: string | null;
  recurring_interval_count?: number | null;
  trial_period_days?: number | null;
  trial_price?: number | null;
  status?: string;
  mode?: string;
  external_id?: string | null;
};

export type CreemPriceVersion = {
  id: string;
  price: number;
  currency: string;
  billing_type?: string;
  billing_period?: string;
  recurring_interval?: string | null;
  recurring_interval_count?: number | null;
  current?: boolean;
};

export type CreemDiscountRecord = {
  id: string;
  status?: string;
  name?: string;
  code: string;
  type?: "percentage" | "fixed";
  amount?: number;
  currency?: string;
  percentage?: number;
  duration?: "once" | "forever" | "repeating";
  duration_in_months?: number | null;
  applies_to_products?: string[];
  external_id?: string | null;
  redeem_count?: number;
  expiry_date?: string | null;
  max_redemptions?: number | null;
};

export type CreemWebhookEndpoint = {
  id: string;
  url?: string;
  status?: string;
  events?: string[];
  name?: string | null;
  delivery_mode?: string;
  mode?: string;
  store_id?: string;
  secret?: string;
};

export type CreemClient = {
  readonly mode: CreemMode;
  readonly baseUrl: string;
  /** True when Creem accepts the key; false on 401/403 (invalid key or missing scope). */
  verifyCredentials(): Promise<boolean>;
  listProducts(): Promise<CreemProductRecord[]>;
  listProductPrices(productId: string): Promise<CreemPriceVersion[]>;
  listCatalog(): Promise<WebCatalogProduct[]>;
  createDiscount(input: {
    name: string;
    code: string;
    percentOff: number;
    duration: "once" | "forever" | "repeating";
    durationInMonths?: number | null;
    appliesToProducts?: readonly string[];
    externalId?: string;
  }): Promise<CreemDiscountRecord>;
  getDiscount(id: string): Promise<CreemDiscountRecord | null>;
  getDiscountByCode(code: string): Promise<CreemDiscountRecord | null>;
  findActiveDiscountByCode(code: string): Promise<CreemDiscountRecord | null>;
  updateDiscount(
    id: string,
    input: {
      name?: string;
      percentOff?: number;
      duration?: "once" | "forever" | "repeating";
      durationInMonths?: number | null;
      appliesToProducts?: readonly string[];
    },
  ): Promise<CreemDiscountRecord>;
  /** Stops the code working by expiring it now (restorable with `enableDiscount`). */
  disableDiscount(id: string, now?: Date): Promise<void>;
  /** Clears the expiry `disableDiscount` set, so the code works again. */
  enableDiscount(id: string): Promise<void>;
  deleteDiscount(id: string): Promise<void>;
  listWebhooks(): Promise<CreemWebhookEndpoint[]>;
  getWebhook(id: string): Promise<CreemWebhookEndpoint | null>;
  createWebhook(input: {
    url: string;
    events: readonly string[];
    name?: string;
  }): Promise<CreemWebhookEndpoint>;
  updateWebhook(
    id: string,
    input: {
      url?: string;
      name?: string | null;
      status?: "enabled" | "disabled";
      events?: readonly string[];
    },
  ): Promise<CreemWebhookEndpoint>;
  getWebhookSecret(id: string): Promise<string | null>;
  deleteWebhook(id: string): Promise<void>;
  getCustomerEmail(customerId: string): Promise<string | null>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function errorMessageFromBody(
  body: unknown,
  status: number,
): { message: string; code: string | null } {
  if (!isRecord(body)) {
    return { message: `Creem API returned HTTP ${status}`, code: null };
  }
  const rawMessage = body.message;
  const message = Array.isArray(rawMessage)
    ? rawMessage.filter((part): part is string => typeof part === "string").join("; ")
    : typeof rawMessage === "string"
      ? rawMessage
      : `Creem API returned HTTP ${status}`;
  const code =
    (typeof body.code === "string" && body.code) ||
    (typeof body.error === "string" && body.error) ||
    null;
  return { message: message || `Creem API returned HTTP ${status}`, code };
}

function catalogProduct(
  product: CreemProductRecord,
  prices: CreemPriceVersion[],
): WebCatalogProduct {
  const currency = (product.currency ?? "usd").toLowerCase();
  const mappedPrices =
    prices.length > 0
      ? prices.map((price) => ({
          id: price.id,
          currency: (price.currency ?? product.currency ?? currency).toLowerCase(),
          unitAmount: typeof price.price === "number" ? price.price : null,
          interval: price.recurring_interval ?? null,
          intervalCount: price.recurring_interval_count ?? null,
          active: price.current !== false,
        }))
      : typeof product.price === "number"
        ? [
            {
              id: `${product.id}_price`,
              currency,
              unitAmount: product.price,
              interval: product.recurring_interval ?? null,
              intervalCount: product.recurring_interval_count ?? null,
              active: true,
            },
          ]
        : [];
  return {
    id: product.id,
    name: product.name ?? product.id,
    active: product.status !== "archived",
    prices: mappedPrices,
  };
}

export function createCreemClient(options: {
  apiKey: string;
  mode: CreemMode;
  fetch?: CreemFetch;
}): CreemClient {
  const baseUrl = CREEM_API_BASE[options.mode];
  const fetchFn: CreemFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const apiKey = options.apiKey.trim();

  async function request<T>(
    path: string,
    input: {
      method?: string;
      query?: Record<string, string | number | null | undefined>;
      body?: unknown;
      allow404?: boolean;
    } = {},
  ): Promise<T | null> {
    const url = new URL(`${baseUrl}${path}`);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value === null || value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      "x-api-key": apiKey,
      accept: "application/json",
    };
    if (input.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetchFn(url.toString(), {
      method: input.method ?? "GET",
      headers,
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
    });
    if (response.status === 404 && input.allow404) return null;
    const raw = await response.text();
    let parsed: unknown = null;
    if (raw.length > 0) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const { message, code } = errorMessageFromBody(parsed, response.status);
      throw new CreemApiError(response.status, message, code);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- callers type each endpoint's response
    return parsed as T;
  }

  async function paginate<T>(
    path: string,
    extraQuery: Record<string, string | number | null | undefined> = {},
  ): Promise<T[]> {
    const out: T[] = [];
    let page = 1;
    for (let guard = 0; guard < 1000; guard += 1) {
      const data = await request<{ items?: T[]; pagination?: CreemPagination }>(path, {
        query: { page_number: page, page_size: 100, ...extraQuery },
      });
      const items = Array.isArray(data?.items) ? data.items : [];
      out.push(...items);
      const next = data?.pagination?.next_page;
      if (typeof next !== "number" || next <= page || items.length === 0) break;
      page = next;
    }
    return out;
  }

  async function listProductPrices(productId: string): Promise<CreemPriceVersion[]> {
    const data = await request<{ items?: CreemPriceVersion[] }>(
      `/products/${encodeURIComponent(productId)}/prices`,
      { allow404: true },
    );
    return Array.isArray(data?.items) ? data.items : [];
  }

  return {
    mode: options.mode,
    baseUrl,

    async verifyCredentials() {
      try {
        await request("/products/search", { query: { page_size: 1, page_number: 1 } });
        return true;
      } catch (error) {
        if (error instanceof CreemApiError && (error.status === 401 || error.status === 403)) {
          return false;
        }
        throw error;
      }
    },

    listProducts() {
      return paginate<CreemProductRecord>("/products/search");
    },

    listProductPrices,

    async listCatalog() {
      const products = await paginate<CreemProductRecord>("/products/search");
      const out: WebCatalogProduct[] = [];
      for (const product of products) {
        let prices: CreemPriceVersion[] = [];
        try {
          prices = await listProductPrices(product.id);
        } catch (error) {
          // A newer products endpoint on an older store: fall back to the product's own price.
          if (!(error instanceof CreemApiError && error.status === 404)) throw error;
        }
        out.push(catalogProduct(product, prices));
      }
      return out;
    },

    async createDiscount(input) {
      const data = await request<CreemDiscountRecord>("/discounts", {
        method: "POST",
        body: {
          name: input.name,
          code: input.code,
          type: "percentage",
          percentage: input.percentOff,
          duration: input.duration,
          ...(input.duration === "repeating" && input.durationInMonths
            ? { duration_in_months: input.durationInMonths }
            : {}),
          ...(input.appliesToProducts && input.appliesToProducts.length > 0
            ? { applies_to_products: [...input.appliesToProducts] }
            : {}),
          ...(input.externalId ? { external_id: input.externalId } : {}),
        },
      });
      if (!data) throw new CreemApiError(500, "Creem returned no discount");
      return data;
    },

    getDiscount(id) {
      return request<CreemDiscountRecord>("/discounts", {
        query: { discount_id: id },
        allow404: true,
      });
    },

    getDiscountByCode(code) {
      return request<CreemDiscountRecord>("/discounts", {
        query: { discount_code: code },
        allow404: true,
      });
    },

    async findActiveDiscountByCode(code) {
      const discount = await request<CreemDiscountRecord>("/discounts", {
        query: { discount_code: code },
        allow404: true,
      });
      return discount && discount.status === "active" ? discount : null;
    },

    async updateDiscount(id, input) {
      const data = await request<CreemDiscountRecord>(`/discounts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.percentOff !== undefined ? { percentage: input.percentOff } : {}),
          ...(input.duration !== undefined ? { duration: input.duration } : {}),
          ...(input.durationInMonths !== undefined
            ? { duration_in_months: input.durationInMonths }
            : {}),
          ...(input.appliesToProducts !== undefined
            ? { applies_to_products: [...input.appliesToProducts] }
            : {}),
        },
      });
      if (!data) throw new CreemApiError(500, "Creem returned no discount");
      return data;
    },

    async deleteDiscount(id) {
      try {
        await request(`/discounts/${encodeURIComponent(id)}/delete`, {
          method: "DELETE",
        });
      } catch (error) {
        // Deleting an already-deleted discount is the state the caller asked for.
        if (error instanceof CreemApiError && error.status === 404) return;
        throw error;
      }
    },

    async disableDiscount(id, now = new Date()) {
      // Creem discounts have no active flag, and a deleted one cannot come back: an expiry in
      // the past turns the code off (status `expired`) and clearing it turns it back on.
      await request(`/discounts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { expiry_date: now.toISOString() },
      });
    },

    async enableDiscount(id) {
      // Unverified: that PATCH accepts `expiry_date: null` to clear the expiry (the docs list
      // `expiry_date` as writable but do not show clearing it); the sandbox run checks it.
      await request(`/discounts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { expiry_date: null },
      });
    },

    listWebhooks() {
      return paginate<CreemWebhookEndpoint>("/webhooks");
    },

    getWebhook(id) {
      return request<CreemWebhookEndpoint>(`/webhooks/${encodeURIComponent(id)}`, {
        allow404: true,
      });
    },

    async createWebhook(input) {
      const data = await request<CreemWebhookEndpoint>("/webhooks", {
        method: "POST",
        body: {
          url: input.url,
          name: input.name ?? "betterrewards",
          events: [...input.events],
        },
      });
      if (!data) throw new CreemApiError(500, "Creem returned no webhook endpoint");
      return data;
    },

    async updateWebhook(id, input) {
      const data = await request<CreemWebhookEndpoint>(`/webhooks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: {
          ...(input.url !== undefined ? { url: input.url } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.events !== undefined ? { events: [...input.events] } : {}),
        },
      });
      if (!data) throw new CreemApiError(500, "Creem returned no webhook endpoint");
      return data;
    },

    async getWebhookSecret(id) {
      const data = await request<{ secret?: string }>(
        `/webhooks/${encodeURIComponent(id)}/secret`,
        { allow404: true },
      );
      return typeof data?.secret === "string" && data.secret.length > 0 ? data.secret : null;
    },

    async deleteWebhook(id) {
      try {
        await request(`/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" });
      } catch (error) {
        if (error instanceof CreemApiError && error.status === 404) return;
        throw error;
      }
    },

    async getCustomerEmail(customerId) {
      const data = await request<{ email?: string | null }>("/customers", {
        query: { customer_id: customerId },
        allow404: true,
      });
      return typeof data?.email === "string" && data.email.length > 0 ? data.email : null;
    },
  };
}
