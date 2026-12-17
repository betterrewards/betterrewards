import type { ProviderMode } from "../../../provider-config";
import type { WebCatalogProduct, WebCatalogPrice } from "../../web/catalog";

/**
 * Polar API client (https://polar.sh/docs/api-reference): REST over `fetch`, no SDK.
 *
 * Sandbox and production are separate environments with separate access tokens:
 * `https://sandbox-api.polar.sh/v1` and `https://api.polar.sh/v1`. A token only works against
 * the environment that issued it, so the mode is the base URL that accepts the token.
 */

export const POLAR_API_BASE_URL: Record<ProviderMode, string> = {
  sandbox: "https://sandbox-api.polar.sh/v1",
  live: "https://api.polar.sh/v1",
};

const POLAR_API_VERSION = "2026-10";
const PAGE_LIMIT = 100;

export type PolarFetch = typeof fetch;

export class PolarApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "PolarApiError";
  }
}

export function isPolarAuthError(error: unknown): error is PolarApiError {
  return error instanceof PolarApiError && (error.status === 401 || error.status === 403);
}

export type PolarPagination = { total_count?: number; max_page?: number };
export type PolarList<T> = { items?: T[]; pagination?: PolarPagination };

export type PolarProductPrice = {
  id: string;
  amount_type?: string;
  price_amount?: number | null;
  price_currency?: string;
  is_archived?: boolean;
  product_id?: string;
  [key: string]: unknown;
};

export type PolarProduct = {
  id: string;
  name: string;
  is_archived?: boolean;
  visibility?: string;
  recurring_interval?: string | null;
  recurring_interval_count?: number | null;
  prices?: readonly PolarProductPrice[];
  [key: string]: unknown;
};

export type PolarDiscount = {
  id: string;
  name?: string;
  code?: string | null;
  type?: string;
  basis_points?: number;
  duration?: string;
  duration_in_months?: number | null;
  starts_at?: string | null;
  ends_at?: string | null;
  max_redemptions?: number | null;
  max_redemptions_per_customer?: number | null;
  redemptions_count?: number;
  products?: ReadonlyArray<{ id?: string } | string>;
  metadata?: Record<string, unknown>;
};

export type PolarDiscountCreate = {
  name: string;
  type: "percentage";
  basis_points: number;
  duration: "once" | "forever" | "repeating";
  duration_in_months?: number;
  code?: string;
  products?: readonly string[];
  metadata?: Record<string, string>;
};

export type PolarDiscountUpdate = {
  name?: string;
  code?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  max_redemptions?: number | null;
  max_redemptions_per_customer?: number | null;
  duration?: "once" | "forever" | "repeating";
  duration_in_months?: number | null;
  basis_points?: number | null;
  products?: readonly string[] | null;
};

export type PolarWebhookEndpoint = {
  id: string;
  url: string;
  secret: string;
  format?: string;
  api_version?: string;
  events: string[];
  enabled?: boolean;
  uses_standard_webhook_signature?: boolean | null;
  name?: string | null;
};

export type PolarWebhookEndpointCreate = {
  url: string;
  events: readonly string[];
  format?: "raw" | "discord" | "slack";
  name?: string;
  apiVersion?: string;
};

export type PolarWebhookEndpointUpdate = {
  url?: string;
  events?: readonly string[];
  enabled?: boolean;
  format?: "raw" | "discord" | "slack";
  name?: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseErrorBody(text: string, status: number): { code: string | null; message: string } {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const record = parsed;
      const code =
        typeof record.error === "string"
          ? record.error
          : typeof record.code === "string"
            ? record.code
            : null;
      const detail =
        typeof record.error_description === "string"
          ? record.error_description
          : typeof record.detail === "string"
            ? record.detail
            : typeof record.message === "string"
              ? record.message
              : null;
      if (code || detail) {
        return {
          code,
          message: detail ?? `Polar API request failed (${status}${code ? ` ${code}` : ""})`,
        };
      }
    }
  } catch {
    // Non-JSON error body; use the status only.
  }
  return { code: null, message: `Polar API request failed (${status})` };
}

export class PolarClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: PolarFetch;
  private readonly now: () => Date;

  constructor(input: { apiKey: string; mode: ProviderMode; fetch?: PolarFetch; now?: () => Date }) {
    this.apiKey = input.apiKey;
    this.baseUrl = POLAR_API_BASE_URL[input.mode];
    this.fetchImpl = input.fetch ?? globalThis.fetch;
    this.now = input.now ?? (() => new Date());
  }

  private async request<T>(
    method: string,
    path: string,
    input: { query?: Record<string, string | number | undefined>; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.apiKey}`,
      accept: "application/json",
      "polar-version": POLAR_API_VERSION,
    };
    if (input.body !== undefined) headers["content-type"] = "application/json";
    const response = await this.fetchImpl(url.toString(), {
      method,
      headers,
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      const { code, message } = parseErrorBody(text, response.status);
      throw new PolarApiError(response.status, message, code);
    }
    if (!text) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller chose T to match its endpoint
      return undefined as T;
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- response shape is the endpoint's documented JSON
    return JSON.parse(text) as T;
  }

  private async paginate<T>(
    path: string,
    query: Record<string, string | number | undefined> = {},
    limit = PAGE_LIMIT,
  ): Promise<T[]> {
    const items: T[] = [];
    let page = 1;
    for (;;) {
      const result = await this.request<PolarList<T>>("GET", path, {
        query: { ...query, page, limit },
      });
      const pageItems = result.items ?? [];
      items.push(...pageItems);
      const maxPage = result.pagination?.max_page ?? page;
      if (pageItems.length === 0 || page >= maxPage || page >= 1000) break;
      page += 1;
    }
    return items;
  }

  /** Reads one product: confirms the token works against this client's base URL. */
  async verifyCredentials(): Promise<{ ok: true }> {
    await this.request<PolarList<PolarProduct>>("GET", "/products/", {
      query: { page: 1, limit: 1 },
    });
    return { ok: true };
  }

  async listProducts(): Promise<PolarProduct[]> {
    return this.paginate<PolarProduct>("/products/");
  }

  /** Products and prices in the shared web catalog shape. */
  async listCatalog(): Promise<WebCatalogProduct[]> {
    return polarProductsToWebCatalog(await this.listProducts());
  }

  async createDiscount(input: PolarDiscountCreate): Promise<PolarDiscount> {
    return this.request<PolarDiscount>("POST", "/discounts/", { body: input });
  }

  async getDiscount(id: string): Promise<PolarDiscount | null> {
    try {
      return await this.request<PolarDiscount>("GET", `/discounts/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof PolarApiError && error.status === 404) return null;
      throw error;
    }
  }

  async updateDiscount(id: string, input: PolarDiscountUpdate): Promise<PolarDiscount> {
    return this.request<PolarDiscount>("PATCH", `/discounts/${encodeURIComponent(id)}`, {
      body: input,
    });
  }

  async deleteDiscount(id: string): Promise<void> {
    try {
      await this.request<unknown>("DELETE", `/discounts/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof PolarApiError && error.status === 404) return;
      throw error;
    }
  }

  /** Polar discounts have no enabled flag: a past `ends_at` disables the code, null restores it. */
  async setDiscountActive(id: string, active: boolean): Promise<PolarDiscount> {
    return this.updateDiscount(id, {
      ends_at: active ? null : this.now().toISOString(),
    });
  }

  /** All discounts, across pages, filtered by code (the API's `query` filters names only). */
  async listDiscounts(): Promise<PolarDiscount[]> {
    return this.paginate<PolarDiscount>("/discounts/");
  }

  /** Finds the active discount carrying this code, case-insensitively. */
  async findActiveDiscountByCode(code: string): Promise<PolarDiscount | null> {
    const wanted = code.trim().toLowerCase();
    if (!wanted) return null;
    const now = this.now();
    const discounts = await this.listDiscounts();
    return (
      discounts.find(
        (discount) =>
          discount.code?.toLowerCase() === wanted && isPolarDiscountActive(discount, now),
      ) ?? null
    );
  }

  async createWebhookEndpoint(input: PolarWebhookEndpointCreate): Promise<PolarWebhookEndpoint> {
    return this.request<PolarWebhookEndpoint>("POST", "/webhooks/endpoints", {
      body: {
        url: input.url,
        format: input.format ?? "raw",
        api_version: input.apiVersion ?? POLAR_API_VERSION,
        events: [...input.events],
        ...(input.name ? { name: input.name } : {}),
      },
    });
  }

  async listWebhookEndpoints(): Promise<PolarWebhookEndpoint[]> {
    return this.paginate<PolarWebhookEndpoint>("/webhooks/endpoints");
  }

  async updateWebhookEndpoint(
    id: string,
    input: PolarWebhookEndpointUpdate,
  ): Promise<PolarWebhookEndpoint> {
    return this.request<PolarWebhookEndpoint>(
      "PATCH",
      `/webhooks/endpoints/${encodeURIComponent(id)}`,
      { body: input },
    );
  }

  async deleteWebhookEndpoint(id: string): Promise<void> {
    try {
      await this.request<unknown>("DELETE", `/webhooks/endpoints/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof PolarApiError && error.status === 404) return;
      throw error;
    }
  }
}

export function createPolarClient(input: {
  apiKey: string;
  mode: ProviderMode;
  fetch?: PolarFetch;
  now?: () => Date;
}): PolarClient {
  return new PolarClient(input);
}

/**
 * Detects which environment issued the token by checking the preferred base URL first, then the
 * other one. Only auth failures fall through to the second environment; network and server
 * errors surface as-is.
 */
export async function detectPolarMode(input: {
  apiKey: string;
  preferredMode?: ProviderMode;
  fetch?: PolarFetch;
}): Promise<ProviderMode> {
  const modes: ProviderMode[] = input.preferredMode
    ? [input.preferredMode, input.preferredMode === "sandbox" ? "live" : "sandbox"]
    : ["sandbox", "live"];
  let authFailure: PolarApiError | null = null;
  for (const mode of modes) {
    const client = createPolarClient({ apiKey: input.apiKey, mode, fetch: input.fetch });
    try {
      await client.verifyCredentials();
      return mode;
    } catch (error) {
      if (isPolarAuthError(error)) {
        authFailure = error;
        continue;
      }
      throw error;
    }
  }
  throw new PolarApiError(
    authFailure?.status ?? 401,
    "Polar did not accept this access token",
    "invalid_token",
  );
}

/** Whether a Polar discount code is redeemable at `now`. */
export function isPolarDiscountActive(discount: PolarDiscount, now: Date): boolean {
  if (!discount.code) return false;
  if (discount.starts_at) {
    const startsAt = Date.parse(discount.starts_at);
    if (Number.isFinite(startsAt) && startsAt > now.getTime()) return false;
  }
  if (discount.ends_at) {
    const endsAt = Date.parse(discount.ends_at);
    if (Number.isFinite(endsAt) && endsAt <= now.getTime()) return false;
  }
  if (
    typeof discount.max_redemptions === "number" &&
    discount.max_redemptions > 0 &&
    (discount.redemptions_count ?? 0) >= discount.max_redemptions
  ) {
    return false;
  }
  return true;
}

function intervalOf(product: PolarProduct): string | null {
  return typeof product.recurring_interval === "string" ? product.recurring_interval : null;
}

function intervalCountOf(product: PolarProduct): number | null {
  return typeof product.recurring_interval_count === "number"
    ? product.recurring_interval_count
    : null;
}

/** Structural mapping from Polar products (with embedded prices) to the shared catalog. */
export function polarProductsToWebCatalog(products: readonly PolarProduct[]): WebCatalogProduct[] {
  return products.map((product) => {
    const prices: WebCatalogPrice[] = (product.prices ?? []).map((price) => ({
      id: price.id,
      currency: (price.price_currency ?? "").toLowerCase(),
      // Fixed prices carry `price_amount`; custom, seat, unit and metered prices do not.
      unitAmount: typeof price.price_amount === "number" ? price.price_amount : null,
      interval: intervalOf(product),
      intervalCount: intervalCountOf(product),
      active: !price.is_archived,
    }));
    return {
      id: product.id,
      name: product.name,
      active: !product.is_archived,
      prices,
    };
  });
}
