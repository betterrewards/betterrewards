// Type surface of @betterrewards/dodo for consumers (the app compiles under DOM libs, where
// the shared Standard Webhooks source trips TS 7's ArrayBuffer generic; its own build checks it).
export declare const DODO_PROVIDER: "dodo";
export declare const DODO_REQUIRED_EVENTS: readonly [
  "payment.succeeded",
  "payment.failed",
  "refund.succeeded",
  "refund.failed",
  "dispute.opened",
  "dispute.won",
  "dispute.lost",
  "subscription.active",
  "subscription.renewed",
  "subscription.on_hold",
  "subscription.plan_changed",
  "subscription.cancelled",
  "subscription.expired",
  "subscription.failed",
];
export type DodoRequiredEvent = (typeof DODO_REQUIRED_EVENTS)[number];
export type DodoMetadataValue = string | number | boolean;
export type DodoMetadata = Record<string, DodoMetadataValue>;
export type DodoCustomer = {
  customer_id: string;
  email?: string | null;
  name?: string | null;
  metadata?: DodoMetadata | null;
};
export type DodoProductCartItem = {
  product_id: string;
  quantity?: number | null;
  addons?: readonly { addon_id: string; quantity?: number | null }[] | null;
  amount?: number | null;
};
export type DodoDiscount = {
  discount_id: string;
  code?: string | null;
  type?: string | null;
  amount?: number | null;
  position?: number | null;
  times_used?: number | null;
  restricted_to?: readonly string[] | null;
  subscription_cycles?: number | null;
  expires_at?: string | null;
  starts_at?: string | null;
  usage_limit?: number | null;
  name?: string | null;
  metadata?: DodoMetadata | null;
};
export type DodoPayment = {
  payment_id: string;
  total_amount: number;
  tax?: number | null;
  currency: string;
  customer?: DodoCustomer | null;
  product_cart?: readonly DodoProductCartItem[] | null;
  product_id?: string | null;
  discount_id?: string | null;
  discounts?: readonly DodoDiscount[] | null;
  subscription_id?: string | null;
  subscription_ids?: readonly string[] | null;
  metadata?: DodoMetadata | null;
  created_at?: string | null;
  status?: string | null;
  charge_type?: "new" | "renewal" | "plan_change" | "on_demand" | null;
  service_periods?:
    | readonly {
        subscription_id: string;
        starts_at?: string | null;
        ends_at?: string | null;
      }[]
    | null;
  is_multi_subscription?: boolean | null;
  is_update_payment_method?: boolean | null;
};
export type DodoRefund = {
  refund_id: string;
  payment_id: string;
  amount?: number | null;
  currency?: string | null;
  status?: string | null;
  is_partial?: boolean | null;
  created_at?: string | null;
  metadata?: DodoMetadata | null;
  customer?: DodoCustomer | null;
  reason?: string | null;
};
export type DodoDispute = {
  dispute_id: string;
  payment_id: string;
  amount?: string | number | null;
  currency?: string | null;
  dispute_status?: string | null;
  dispute_stage?: string | null;
  created_at?: string | null;
  customer?: DodoCustomer | null;
};
export type DodoSubscription = {
  subscription_id: string;
  product_id?: string | null;
  status?: string | null;
  metadata?: DodoMetadata | null;
  customer?: DodoCustomer | null;
  created_at?: string | null;
  cancelled_at?: string | null;
  expires_at?: string | null;
  next_billing_date?: string | null;
  previous_billing_date?: string | null;
  payment_id?: string | null;
};
export type DodoWebhookEnvelope<T = unknown> = {
  business_id?: string;
  type: string;
  timestamp: string;
  data: T;
};
export type DodoEventCategory =
  | "payment_succeeded"
  | "refund_succeeded"
  | "refund_failed"
  | "dispute_opened"
  | "dispute_won"
  | "subscription_plan_changed"
  | "subscription_ended"
  | "subscription_context"
  | "ignored";
export declare function classifyDodoEvent(type: string): DodoEventCategory;
export declare function dodoCustomerKey(customerId: string): string;
export declare function dodoPaymentKey(paymentId: string): string;
export declare function dodoIdFromKey(key: string): string | null;
export type VerifyDodoWebhookInput = {
  headers: Headers | Record<string, string | undefined>;
  body: string;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
};
export declare function verifyDodoWebhook(input: VerifyDodoWebhookInput): Promise<string>;
export declare const CLICK_COOKIE: string;
export declare function readClickId(cookieHeader: string | null | undefined): string | null;
export declare function referralMetadata(
  clickId: string | null | undefined,
): Record<string, string>;
export declare function withReferral<
  T extends { metadata?: Record<string, string> } & Record<string, unknown>,
>(params: T, clickId: string | null | undefined): T;
export declare function withReferralLink(url: string, clickId: string | null | undefined): string;
