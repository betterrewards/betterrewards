import type { ProviderMode } from "../../../provider-config";
import type { WebCatalogProduct } from "../../web/catalog";

/**
 * Dodo Payments REST client (https://docs.dodopayments.com/api-reference/introduction): a plain
 * fetch wrapper, no SDK dependency. Test mode uses https://test.dodopayments.com with keys
 * starting `dodo_test_`; live uses https://live.dodopayments.com with `dodo_live_`. A key from
 * one mode is refused (401) by the other server, and GET /me reports which mode accepted it.
 * Docs: https://docs.dodopayments.com/api-reference/me/get-me
 */

export const DODO_TEST_BASE_URL = "https://test.dodopayments.com";
export const DODO_LIVE_BASE_URL = "https://live.dodopayments.com";

const PAGE_SIZE = 100;
const MAX_PAGES = 100;
/** Dodo refuses a longer `code` filter; its codes are far shorter. */
const MAX_CODE_FILTER_LENGTH = 50;

export class DodoApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "DodoApiError";
    this.status = status;
    this.code = code;
  }
}

type Fetch = typeof fetch;

export type DodoMeResponse = {
  business_id: string;
  business_name?: string | null;
  live_mode: boolean;
};

export type DodoDiscountType = "percentage" | "flat";
export type DodoMetadataValue = string | number | boolean;

export type DodoDiscount = {
  discount_id: string;
  business_id?: string;
  code: string;
  type: DodoDiscountType;
  amount: number;
  times_used?: number;
  restricted_to?: string[];
  subscription_cycles?: number | null;
  usage_limit?: number | null;
  per_customer_usage_limit?: number | null;
  expires_at?: string | null;
  starts_at?: string | null;
  name?: string | null;
  preserve_on_plan_change?: boolean;
  customer_eligibility?: string;
  metadata?: Record<string, DodoMetadataValue>;
  created_at?: string;
};

export type DodoDiscountInput = {
  type: DodoDiscountType;
  /** Basis points for `percentage` (1500 = 15%). */
  amount: number;
  code?: string | null;
  name?: string | null;
  restricted_to?: string[] | null;
  subscription_cycles?: number | null;
  usage_limit?: number | null;
  expires_at?: string | null;
  starts_at?: string | null;
  metadata?: Record<string, DodoMetadataValue>;
  preserve_on_plan_change?: boolean;
};

export type DodoDiscountPatch = Partial<DodoDiscountInput>;

export type DodoWebhookEndpoint = {
  id: string;
  url: string;
  description?: string | null;
  disabled?: boolean | null;
  filter_types?: string[] | null;
  metadata?: Record<string, string>;
  created_at?: string;
  updated_at?: string;
};

export type DodoProduct = {
  product_id: string;
  name?: string | null;
  is_recurring?: boolean;
  currency?: string | null;
  price?: number | null;
  price_detail?: {
    type: "one_time_price" | "recurring_price" | "usage_based_price";
    currency?: string;
    price?: number;
    fixed_price?: number;
    payment_frequency_count?: number;
    payment_frequency_interval?: string;
    subscription_period_count?: number;
    subscription_period_interval?: string;
  } | null;
  archived?: boolean | null;
  metadata?: Record<string, unknown>;
};

export type DodoSubscription = {
  subscription_id: string;
  product_id: string;
  status?: string;
  metadata?: Record<string, DodoMetadataValue> | null;
  customer?: {
    customer_id: string;
    email?: string | null;
    name?: string | null;
    metadata?: Record<string, DodoMetadataValue> | null;
  } | null;
  created_at?: string;
  cancelled_at?: string | null;
  expires_at?: string | null;
};

type RequestOptions = {
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  allow404?: boolean;
  allow422?: boolean;
};

export type CreateDodoClientInput = {
  apiKey: string;
  mode?: ProviderMode;
  baseUrl?: string;
  /** Injected for tests; defaults to the runtime's global fetch. */
  fetch?: Fetch;
  now?: () => Date;
};

export type DodoClient = ReturnType<typeof createDodoClient>;

/** The mode a tagged key belongs to; legacy untagged keys work on either server and are probed. */
export function dodoModeFromApiKey(apiKey: string | null | undefined): ProviderMode | null {
  const key = apiKey?.trim() ?? "";
  if (key.startsWith("dodo_test_")) return "sandbox";
  if (key.startsWith("dodo_live_")) return "live";
  return null;
}

function errorDetails(parsed: unknown): { message: string | null; code: string | null } {
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded plain object
    const record = parsed as Record<string, unknown>;
    const errorValue = record.error;
    const nested =
      typeof errorValue === "object" && errorValue !== null && !Array.isArray(errorValue)
        ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- guarded plain object
          (errorValue as Record<string, unknown>)
        : null;
    const message = [record.message, record.error, nested?.message].find(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    const code = [record.error_code, record.code, nested?.code].find(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    return { message: message ?? null, code: code ?? null };
  }
  return { message: null, code: null };
}

function normalizeInterval(value: string | null | undefined): string | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  return lower === "day" || lower === "week" || lower === "month" || lower === "year"
    ? lower
    : lower;
}

function productToCatalog(product: DodoProduct): WebCatalogProduct {
  const detail = product.price_detail;
  const prices: WebCatalogProduct["prices"] = [];
  const currency = detail?.currency ?? product.currency;
  if (currency) {
    let unitAmount: number | null = null;
    let interval: string | null = null;
    let intervalCount: number | null = null;
    if (detail?.type === "one_time_price") {
      unitAmount = detail.price ?? product.price ?? null;
    } else if (detail?.type === "recurring_price") {
      unitAmount = detail.price ?? product.price ?? null;
      interval =
        normalizeInterval(detail.payment_frequency_interval) ??
        normalizeInterval(detail.subscription_period_interval) ??
        "month";
      intervalCount = detail.payment_frequency_count ?? 1;
    } else if (detail?.type === "usage_based_price") {
      unitAmount = detail.fixed_price ?? product.price ?? null;
      interval =
        normalizeInterval(detail.payment_frequency_interval) ??
        normalizeInterval(detail.subscription_period_interval) ??
        "month";
      intervalCount = detail.payment_frequency_count ?? 1;
    } else if (product.price != null) {
      unitAmount = product.price;
      if (product.is_recurring) {
        interval = "month";
        intervalCount = 1;
      }
    }
    if (unitAmount !== null) {
      prices.push({
        id: `${product.product_id}:price`,
        currency: currency.toLowerCase(),
        unitAmount,
        interval,
        intervalCount,
        active: !product.archived,
      });
    }
  }
  return {
    id: product.product_id,
    name: product.name?.trim() || product.product_id,
    active: !product.archived,
    prices,
  };
}

export function createDodoClient(input: CreateDodoClientInput) {
  const base = input.baseUrl ?? (input.mode === "live" ? DODO_LIVE_BASE_URL : DODO_TEST_BASE_URL);
  const now = input.now ?? (() => new Date());
  const fetchImpl: Fetch = input.fetch ?? ((url, init) => fetch(url, init));

  async function request<T>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<T | null> {
    const url = new URL(`${base.replace(/\/+$/, "")}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${input.apiKey}`,
      Accept: "application/json",
    };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetchImpl(url.toString(), {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (response.status === 204) return null;
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      if (options.allow404 && response.status === 404) return null;
      if (options.allow422 && response.status === 422) return null;
      const details = errorDetails(parsed);
      throw new DodoApiError(
        response.status,
        details.message ?? `Dodo Payments request failed (${response.status})`,
        details.code,
      );
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller asserts the response shape
    return parsed as T;
  }

  async function paginate<T>(
    path: string,
    query: Record<string, string | number | boolean | undefined> = {},
  ): Promise<T[]> {
    const items: T[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const response = await request<{ items?: T[] }>("GET", path, {
        query: { ...query, page_size: PAGE_SIZE, page_number: page },
      });
      const pageItems = response?.items ?? [];
      items.push(...pageItems);
      if (pageItems.length < PAGE_SIZE) break;
    }
    return items;
  }

  return {
    apiKey: input.apiKey,
    mode: input.mode ?? "sandbox",
    baseUrl: base,
    now,

    /** GET /me: validates the key and reports the business and mode. */
    async verifyCredentials(): Promise<{
      businessId: string;
      businessName: string | null;
      liveMode: boolean;
      mode: ProviderMode;
    }> {
      const me = await request<DodoMeResponse>("GET", "/me");
      if (!me || typeof me.business_id !== "string" || typeof me.live_mode !== "boolean") {
        throw new DodoApiError(502, "Unexpected Dodo Payments /me response");
      }
      return {
        businessId: me.business_id,
        businessName: typeof me.business_name === "string" ? me.business_name : null,
        liveMode: me.live_mode,
        mode: me.live_mode ? "live" : "sandbox",
      };
    },

    /** GET /products, paginated, mapped to the shared web catalog shape. */
    async listCatalog(): Promise<WebCatalogProduct[]> {
      const products = await paginate<DodoProduct>("/products");
      return products.map(productToCatalog);
    },

    /** GET /products raw items (for sandbox checks). */
    async listProducts(): Promise<DodoProduct[]> {
      return paginate<DodoProduct>("/products");
    },

    /** GET /subscriptions/{id}; null when it no longer exists. */
    async getSubscription(subscriptionId: string): Promise<DodoSubscription | null> {
      return request<DodoSubscription>(
        "GET",
        `/subscriptions/${encodeURIComponent(subscriptionId)}`,
        { allow404: true },
      );
    },

    /** POST /discounts: percentage or flat discount with optional code, products and cycles. */
    async createDiscount(body: DodoDiscountInput): Promise<DodoDiscount> {
      const discount = await request<DodoDiscount>("POST", "/discounts", { body });
      if (!discount) throw new DodoApiError(502, "Dodo Payments returned no discount");
      return discount;
    },

    /** GET /discounts/{id}; null when missing or soft-deleted. */
    async getDiscount(discountId: string): Promise<DodoDiscount | null> {
      return request<DodoDiscount>("GET", `/discounts/${encodeURIComponent(discountId)}`, {
        allow404: true,
      });
    },

    /**
     * GET /discounts/code/{code} validates a code. 404 (unknown or deleted) and 422 (expired or
     * usage-limit exhausted) mean no active discount; null.
     */
    async getDiscountByCode(code: string): Promise<DodoDiscount | null> {
      return request<DodoDiscount>("GET", `/discounts/code/${encodeURIComponent(code)}`, {
        allow404: true,
        allow422: true,
      });
    },

    /**
     * The discount with this exact text, whether usable now or not. Looked up through the list,
     * whose filter also matches parts of a code: Dodo lets a code hold a "?", and then refuses the
     * `/discounts/code/{code}` request for it.
     */
    async findDiscountByText(code: string): Promise<DodoDiscount | null> {
      if (code.length > MAX_CODE_FILTER_LENGTH) return null;
      const discounts = await paginate<DodoDiscount>("/discounts", { code });
      return (
        discounts.find((discount) => discount.code.toLowerCase() === code.toLowerCase()) ?? null
      );
    },

    /** An active discount for `code` right now (unknown, expired or exhausted = null). */
    async findActiveDiscountByCode(code: string): Promise<DodoDiscount | null> {
      const discount = await this.getDiscountByCode(code);
      if (!discount) return null;
      const at = now().getTime();
      const starts = discount.starts_at ? Date.parse(discount.starts_at) : null;
      if (starts !== null && Number.isFinite(starts) && starts > at) return null;
      const expires = discount.expires_at ? Date.parse(discount.expires_at) : null;
      if (expires !== null && Number.isFinite(expires) && expires <= at) return null;
      if (
        typeof discount.usage_limit === "number" &&
        discount.usage_limit > 0 &&
        (discount.times_used ?? 0) >= discount.usage_limit
      ) {
        return null;
      }
      return discount;
    },

    /** GET /discounts, paginated. */
    async listDiscounts(): Promise<DodoDiscount[]> {
      return paginate<DodoDiscount>("/discounts");
    },

    /** PATCH /discounts/{id}. */
    async updateDiscount(discountId: string, patch: DodoDiscountPatch): Promise<DodoDiscount> {
      const discount = await request<DodoDiscount>(
        "PATCH",
        `/discounts/${encodeURIComponent(discountId)}`,
        { body: patch },
      );
      if (!discount) throw new DodoApiError(502, "Dodo Payments returned no discount");
      return discount;
    },

    /** DELETE /discounts/{id} soft-deletes a discount (irreversible deactivation). */
    async deleteDiscount(discountId: string): Promise<void> {
      await request<unknown>("DELETE", `/discounts/${encodeURIComponent(discountId)}`, {
        allow404: true,
      });
    },

    /** Disable a discount reversibly by moving its expiry into the past (cleared to enable). */
    async disableDiscount(discountId: string): Promise<DodoDiscount> {
      return this.updateDiscount(discountId, { expires_at: "1970-01-01T00:00:00.000Z" });
    },

    /** GET /webhooks: cursor-paginated endpoint list. */
    async listWebhookEndpoints(): Promise<DodoWebhookEndpoint[]> {
      const endpoints: DodoWebhookEndpoint[] = [];
      let iterator: string | null | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await request<{
          data?: DodoWebhookEndpoint[];
          done?: boolean;
          iterator?: string | null;
        }>("GET", "/webhooks", { query: { limit: PAGE_SIZE, iterator } });
        endpoints.push(...(response?.data ?? []));
        if (response?.done === true || !response?.iterator) break;
        iterator = response.iterator;
      }
      return endpoints;
    },

    /** GET /webhooks/{id}; null when missing. */
    async getWebhookEndpoint(webhookId: string): Promise<DodoWebhookEndpoint | null> {
      return request<DodoWebhookEndpoint>("GET", `/webhooks/${encodeURIComponent(webhookId)}`, {
        allow404: true,
      });
    },

    /** POST /webhooks with the endpoint URL and its event filter. */
    async createWebhookEndpoint(body: {
      url: string;
      description?: string;
      filter_types?: readonly string[];
      metadata?: Record<string, string>;
    }): Promise<DodoWebhookEndpoint> {
      const endpoint = await request<DodoWebhookEndpoint>("POST", "/webhooks", { body });
      if (!endpoint) throw new DodoApiError(502, "Dodo Payments returned no webhook endpoint");
      return endpoint;
    },

    /** PATCH /webhooks/{id}. */
    async updateWebhookEndpoint(
      webhookId: string,
      patch: {
        url?: string;
        description?: string | null;
        disabled?: boolean | null;
        filter_types?: readonly string[] | null;
        metadata?: Record<string, string>;
      },
    ): Promise<DodoWebhookEndpoint> {
      const endpoint = await request<DodoWebhookEndpoint>(
        "PATCH",
        `/webhooks/${encodeURIComponent(webhookId)}`,
        { body: patch },
      );
      if (!endpoint) throw new DodoApiError(502, "Dodo Payments returned no webhook endpoint");
      return endpoint;
    },

    /** DELETE /webhooks/{id}. */
    async deleteWebhookEndpoint(webhookId: string): Promise<void> {
      await request<unknown>("DELETE", `/webhooks/${encodeURIComponent(webhookId)}`, {
        allow404: true,
      });
    },

    /** GET /webhooks/{id}/secret: the signing secret (`whsec_…` / base64). */
    async getWebhookSecret(webhookId: string): Promise<string> {
      const response = await request<{ secret?: string }>(
        "GET",
        `/webhooks/${encodeURIComponent(webhookId)}/secret`,
      );
      if (!response || typeof response.secret !== "string" || response.secret.length === 0) {
        throw new DodoApiError(502, "Dodo Payments returned no webhook signing secret");
      }
      return response.secret;
    },
  };
}

export type DodoAccount = {
  client: DodoClient;
  mode: ProviderMode;
  businessId: string;
  businessName: string | null;
  liveMode: boolean;
};

/**
 * Validates an API key against Dodo Payments and detects its mode. Tagged keys `dodo_test_` /
 * `dodo_live_` are tried on their own server first; legacy untagged keys probe test then live.
 * Throws `DodoApiError` (401/403) when neither server accepts the key.
 * Docs: https://docs.dodopayments.com/api-reference/me/get-me
 */
export async function verifyDodoApiKey(input: {
  apiKey: string;
  fetch?: Fetch;
  now?: () => Date;
  baseUrls?: Partial<Record<ProviderMode, string>>;
}): Promise<DodoAccount> {
  const apiKey = input.apiKey.trim();
  const tagged = dodoModeFromApiKey(apiKey);
  const candidates: ProviderMode[] = tagged
    ? [tagged, tagged === "sandbox" ? "live" : "sandbox"]
    : ["sandbox", "live"];
  let lastAuthError: DodoApiError | null = null;
  for (const candidate of candidates) {
    const baseUrl =
      input.baseUrls?.[candidate] ??
      (candidate === "live" ? DODO_LIVE_BASE_URL : DODO_TEST_BASE_URL);
    const client = createDodoClient({
      apiKey,
      mode: candidate,
      baseUrl,
      fetch: input.fetch,
      now: input.now,
    });
    try {
      const me = await client.verifyCredentials();
      const mode = me.liveMode ? "live" : "sandbox";
      const actualBase = input.baseUrls?.[mode] ?? baseUrl;
      return {
        client:
          mode === candidate
            ? client
            : createDodoClient({
                apiKey,
                mode,
                baseUrl: actualBase,
                fetch: input.fetch,
                now: input.now,
              }),
        mode,
        businessId: me.businessId,
        businessName: me.businessName,
        liveMode: me.liveMode,
      };
    } catch (error) {
      if (error instanceof DodoApiError && (error.status === 401 || error.status === 403)) {
        lastAuthError = error;
        continue;
      }
      throw error;
    }
  }
  throw new DodoApiError(
    401,
    lastAuthError?.message ?? "Dodo Payments did not accept this API key",
    lastAuthError?.code ?? "invalid_key",
  );
}
