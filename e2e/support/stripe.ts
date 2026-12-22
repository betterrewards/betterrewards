import type Stripe from "stripe";

// A small client for the Stripe sandbox suite: form-encoded calls as Stripe documents them,
// each response narrowed by Stripe's own `object` field into the SDK's type, so a field that
// moved between API versions is a type error, and a wrong kind of object fails loudly.

type Objects = {
  product: Stripe.Product;
  price: Stripe.Price;
  customer: Stripe.Customer;
  invoice: Stripe.Invoice;
  invoiceitem: Stripe.InvoiceItem;
  subscription: Stripe.Subscription;
  charge: Stripe.Charge;
  refund: Stripe.Refund;
  dispute: Stripe.Dispute;
  coupon: Stripe.Coupon;
  promotion_code: Stripe.PromotionCode;
  payment_method: Stripe.PaymentMethod;
  payment_intent: Stripe.PaymentIntent;
  "checkout.session": Stripe.Checkout.Session;
  "test_helpers.test_clock": Stripe.TestHelpers.TestClock;
};
export type StripeKind = keyof Objects;
export type StripeObject<K extends StripeKind> = Objects[K];
type Params = Record<string, string | number | boolean>;

function isObject<K extends StripeKind>(value: unknown, kind: K): value is Objects[K] {
  return typeof value === "object" && value !== null && "object" in value && value.object === kind;
}

function isList(value: unknown): value is { object: "list"; data: unknown[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "object" in value &&
    value.object === "list" &&
    "data" in value &&
    Array.isArray(value.data)
  );
}

function errorMessage(value: unknown): string {
  if (typeof value === "object" && value !== null && "error" in value) {
    const { error } = value;
    if (typeof error === "object" && error !== null && "message" in error) {
      return String(error.message);
    }
  }
  return JSON.stringify(value);
}

export function stripeClient(key: string) {
  if (!/^(sk|rk)_test_/.test(key)) throw new Error("STRIPE_API_KEY must be a test-mode key");

  /** One API call; its JSON, or an error with Stripe's message. */
  async function call(method: "GET" | "POST" | "DELETE", path: string, params: Params = {}) {
    const headers = { authorization: `Bearer ${key}` };
    const form = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) form.append(name, String(value));
    const response = await fetch(
      `https://api.stripe.com/v1${path}`,
      method === "GET"
        ? { method, headers }
        : {
            method,
            headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
            body: form,
          },
    );
    const json: unknown = await response.json();
    if (!response.ok) throw new Error(`Stripe ${method} ${path}: ${errorMessage(json)}`);
    return json;
  }

  return {
    call,
    /** A call that returns one object of `kind`. */
    async one<K extends StripeKind>(
      kind: K,
      method: "GET" | "POST",
      path: string,
      params?: Params,
    ): Promise<Objects[K]> {
      const json = await call(method, path, params);
      if (!isObject(json, kind)) throw new Error(`expected a ${kind} from ${method} ${path}`);
      return json;
    },
    /** A list call: its objects of `kind`. */
    async list<K extends StripeKind>(kind: K, path: string): Promise<Objects[K][]> {
      const json = await call("GET", path);
      if (!isList(json)) throw new Error(`expected a list from GET ${path}`);
      return json.data.filter((item): item is Objects[K] => isObject(item, kind));
    },
  };
}

export type StripeClient = ReturnType<typeof stripeClient>;

/** The id of an expandable field (a string, or the expanded object). */
export function idOf(value: string | { id: string } | null | undefined): string {
  if (!value) throw new Error("missing Stripe reference");
  return typeof value === "string" ? value : value.id;
}
