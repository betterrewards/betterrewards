import type { RevenueLineItem } from "@betterrewards/core";
import { Stripe } from "stripe";
import { checkoutLineItemToRevenue, invoiceLineToRevenue } from "./normalize";

/**
 * The Stripe reads event processing needs beyond the webhook payload. Implemented with the
 * owner's restricted key; tests use an in-memory fake so no network is involved.
 */
export interface StripeGateway {
  listCheckoutLineItems(sessionId: string): Promise<RevenueLineItem[]>;
  listInvoiceLines(invoiceId: string): Promise<RevenueLineItem[]>;
  /** PaymentIntent that paid an invoice (Invoices: read covers invoice payments). */
  getInvoicePaymentIntentId(invoiceId: string): Promise<string | null>;
  /** Promotion code ids applied to an invoice. */
  getInvoicePromotionCodeIds(invoiceId: string): Promise<string[]>;
  /** The Checkout Session that created a subscription, for attribution signals. */
  findCheckoutSessionForSubscription(subscriptionId: string): Promise<CheckoutSignals | null>;
  /** metadata.betterrewards_referral set on the customer by the SDK at signup. */
  getCustomerMetadata(customerId: string): Promise<Record<string, string>>;
  /** `amountRefunded` leaves out refunds that failed or were cancelled. */
  getCharge(chargeId: string): Promise<{
    amount: number;
    amountRefunded: number;
    paymentIntentId: string | null;
    customerId: string | null;
    /** The customer paid in another currency than the charge's (Adaptive Pricing). */
    paidInOtherCurrency?: boolean;
  }>;
  /** Whether a Checkout Session owns this PaymentIntent (handled via checkout.session.completed). */
  hasCheckoutSessionForPaymentIntent?(paymentIntentId: string): Promise<boolean>;
  /** Whether a Stripe Invoice owns this PaymentIntent (handled via invoice.paid). */
  hasInvoiceForPaymentIntent?(paymentIntentId: string): Promise<boolean>;
  /** Customer email for self-referral checks when a PaymentIntent has no receipt_email. */
  getCustomerEmail?(customerId: string): Promise<string | null>;
}

export type CheckoutSignals = {
  sessionId: string;
  clientReferenceId: string | null;
  metadata: Record<string, string>;
  promotionCodeIds: string[];
};

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  value == null ? null : typeof value === "string" ? value : value.id;

export function createStripeClient(apiKey: string): Stripe {
  return new Stripe(apiKey, {
    appInfo: { name: "betterrewards" },
    maxNetworkRetries: 2,
    timeout: 20_000,
  });
}

export function promotionCodeIdsFromDiscounts(
  discounts:
    | ReadonlyArray<{ promotion_code?: string | { id: string } | null } | string>
    | null
    | undefined,
): string[] {
  const ids: string[] = [];
  for (const discount of discounts ?? []) {
    if (typeof discount === "string") continue;
    const id = idOf(discount.promotion_code);
    if (id) ids.push(id);
  }
  return ids;
}

export function createStripeGateway(stripe: Stripe): StripeGateway {
  return {
    async listCheckoutLineItems(sessionId) {
      const items: RevenueLineItem[] = [];
      for await (const item of stripe.checkout.sessions.listLineItems(sessionId, {
        limit: 100,
        expand: ["data.price"],
      })) {
        items.push(checkoutLineItemToRevenue(item));
      }
      return items;
    },

    async listInvoiceLines(invoiceId) {
      const lines: RevenueLineItem[] = [];
      for await (const line of stripe.invoices.listLineItems(invoiceId, { limit: 100 })) {
        lines.push(invoiceLineToRevenue(line));
      }
      return lines;
    },

    async getInvoicePaymentIntentId(invoiceId) {
      const payments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 10 });
      const paid = payments.data.find((payment) => payment.status === "paid") ?? payments.data[0];
      return idOf(paid?.payment.payment_intent);
    },

    async getInvoicePromotionCodeIds(invoiceId) {
      const invoice = await stripe.invoices.retrieve(invoiceId, { expand: ["discounts"] });
      return promotionCodeIdsFromDiscounts(
        invoice.discounts
          .map((discount) =>
            typeof discount === "string" || "deleted" in discount
              ? null
              : { promotion_code: discount.promotion_code },
          )
          .filter((discount) => discount !== null),
      );
    },

    async findCheckoutSessionForSubscription(subscriptionId) {
      const sessions = await stripe.checkout.sessions.list({
        subscription: subscriptionId,
        limit: 1,
      });
      const session = sessions.data[0];
      if (!session) return null;
      return {
        sessionId: session.id,
        clientReferenceId: session.client_reference_id,
        metadata: session.metadata ?? {},
        promotionCodeIds: promotionCodeIdsFromDiscounts(session.discounts),
      };
    },

    async getCustomerMetadata(customerId) {
      const customer = await stripe.customers.retrieve(customerId);
      return "deleted" in customer && customer.deleted ? {} : (customer.metadata ?? {});
    },

    async getCharge(chargeId) {
      // The charge's refunds say which ones failed or were cancelled; a key without Refunds
      // read access still gets the charge, with Stripe's own amount_refunded.
      const charge = await stripe.charges
        .retrieve(chargeId, { expand: ["refunds"] })
        .catch((error: unknown) => {
          if (error instanceof Stripe.errors.StripePermissionError) {
            return stripe.charges.retrieve(chargeId);
          }
          throw error;
        });
      const refunds = charge.refunds?.data;
      const standing =
        refunds && !charge.refunds?.has_more
          ? refunds
              .filter((refund) => refund.status !== "failed" && refund.status !== "canceled")
              .reduce((sum, refund) => sum + refund.amount, 0)
          : null;
      return {
        amount: charge.amount,
        amountRefunded:
          standing === null ? charge.amount_refunded : Math.min(standing, charge.amount_refunded),
        paymentIntentId: idOf(charge.payment_intent),
        customerId: idOf(charge.customer),
        paidInOtherCurrency:
          charge.presentment_details != null &&
          charge.presentment_details.presentment_currency !== charge.currency,
      };
    },

    async hasCheckoutSessionForPaymentIntent(paymentIntentId) {
      const sessions = await stripe.checkout.sessions.list({
        payment_intent: paymentIntentId,
        limit: 1,
      });
      return sessions.data.length > 0;
    },

    async hasInvoiceForPaymentIntent(paymentIntentId) {
      const payments = await stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: paymentIntentId },
        limit: 1,
      });
      return payments.data.length > 0;
    },

    async getCustomerEmail(customerId) {
      const customer = await stripe.customers.retrieve(customerId);
      return "deleted" in customer && customer.deleted ? null : (customer.email ?? null);
    },
  };
}
