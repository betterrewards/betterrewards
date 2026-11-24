// Stripe Dashboard URLs for creating the restricted key with permissions pre-selected. The
// identifiers are `rak_` + Stripe's permission names
// (https://docs.stripe.com/stripe-apps/reference/permissions). Pre-selecting through the URL is
// not documented by Stripe, so the setup page always shows KEY_PERMISSION_CHECKLIST as well.

export const STRIPE_REQUIRED_RAK_PERMISSIONS = [
  "rak_checkout_session_read",
  "rak_invoice_read",
  "rak_charge_read",
  "rak_customer_read",
  "rak_subscription_read",
  "rak_dispute_read",
  "rak_product_read",
  "rak_plan_read",
  "rak_balance_transaction_read",
  "rak_balance_transaction_source_read",
] as const;

export const STRIPE_OPTIONAL_RAK_PERMISSIONS = [
  "rak_coupon_write",
  "rak_promotion_code_write",
  // "Webhook Endpoints, Event Destinations": Write lets the setup page create its own endpoint.
  // Verified in the Dashboard (2026-11); `rak_webhook_endpoint_*` is ignored by Stripe.
  "rak_webhook_read",
  "rak_webhook_write",
] as const;

/**
 * Builds a Stripe Dashboard URL that opens the Restricted API Key creation screen with the
 * key name and all required (plus optional discount & webhook verification) permissions pre-selected.
 */
export function stripeRestrictedKeyUrl(options?: {
  name?: string;
  testMode?: boolean;
  includeOptional?: boolean;
}): string {
  const base = options?.testMode
    ? "https://dashboard.stripe.com/test/apikeys/create"
    : "https://dashboard.stripe.com/apikeys/create";
  const params = new URLSearchParams();
  params.set("name", options?.name?.trim() || "betterrewards");
  for (const permission of STRIPE_REQUIRED_RAK_PERMISSIONS) {
    params.append("permissions[]", permission);
  }
  if (options?.includeOptional ?? true) {
    for (const permission of STRIPE_OPTIONAL_RAK_PERMISSIONS) {
      params.append("permissions[]", permission);
    }
  }
  return `${base}?${params.toString()}`;
}

/**
 * What the owner sets in Stripe's "Create restricted key" form, with Stripe's own labels.
 * Everything else stays at None.
 */
export const KEY_PERMISSION_CHECKLIST = {
  read: [
    "Checkout Sessions",
    "Invoices",
    "Charges",
    "Customers",
    "Subscriptions",
    "Disputes",
    "Products",
    "Prices",
    // Stripe's row name; it also grants Balance (Read), which covers balance transactions.
    "Balance Transaction Sources",
  ],
  /** Lets betterrewards create its own webhook endpoint when the key is saved. */
  webhook: ["Webhook Endpoints, Event Destinations"],
  /** Only needed when programs offer referred customers a discount. */
  discounts: ["Coupons", "Promotion Codes"],
} as const;
