import {
  availablePayeeMethods,
  type PayeeMethod,
  type PayoutChannel,
  providerForPayeeMethod,
} from "@betterrewards/core";
import { type PayoutProvider, payoutProviderSchema } from "@betterrewards/protocol";

/**
 * The API payout channels this instance can pay through and the payee methods each one pays,
 * in the order partners see them. Keyed by the protocol's payout providers, so a provider added
 * there does not compile until it has an entry here. Client-safe: the payouts page uses it too.
 */
const CHANNELS: { readonly [P in PayoutProvider]: PayoutChannel<P> & { label: string } } = {
  paypal: { id: "paypal", label: "PayPal", payeeMethods: ["paypal"] },
  // Wise also pays bank accounts without a Wise account, and Alipay (CNY).
  wise: { id: "wise", label: "Wise", payeeMethods: ["bank_transfer", "wise", "alipay"] },
};

export type ApiPayoutProvider = PayoutProvider;

/** Every API payout channel, in display order. */
export const API_PAYOUT_PROVIDERS: readonly ApiPayoutProvider[] = payoutProviderSchema.options;

/** Which API channels the owner has switched on. */
export type EnabledPayoutProviders = Record<ApiPayoutProvider, boolean>;

/** One value per API channel, compile-time checked for every PayoutProvider. */
export function perPayoutProvider<T>(
  fn: (provider: ApiPayoutProvider) => T,
): Record<ApiPayoutProvider, T> {
  return { paypal: fn("paypal"), wise: fn("wise") };
}

export function payoutChannel(provider: ApiPayoutProvider): PayoutChannel<ApiPayoutProvider> & {
  label: string;
} {
  return CHANNELS[provider];
}

export function isApiPayoutProvider(value: string | null | undefined): value is ApiPayoutProvider {
  return API_PAYOUT_PROVIDERS.some((provider) => provider === value);
}

function enabledChannels(enabled: EnabledPayoutProviders): PayoutChannel<ApiPayoutProvider>[] {
  return API_PAYOUT_PROVIDERS.filter((provider) => enabled[provider]).map(payoutChannel);
}

/** Payee methods partners can choose under the enabled channels (all of them when manual only). */
export function payeeMethodsFor(enabled: EnabledPayoutProviders): readonly PayeeMethod[] {
  return availablePayeeMethods(enabledChannels(enabled));
}

/** The enabled channel that pays a payee method, or "manual". */
export function channelForPayeeMethod(
  method: PayeeMethod | null,
  enabled: EnabledPayoutProviders,
): ApiPayoutProvider | "manual" {
  return providerForPayeeMethod(method, enabledChannels(enabled));
}

/** Canonical webhook URL for a registered payout channel. */
export function payoutWebhookUrl(appUrl: string, provider: ApiPayoutProvider): string {
  return new URL(`/api/webhooks/payouts/${provider}`, appUrl).toString();
}

/** Whether a channel can pay a payee method at all. */
export function channelPays(provider: ApiPayoutProvider, method: PayeeMethod | null): boolean {
  return method !== null && payoutChannel(provider).payeeMethods.includes(method);
}
