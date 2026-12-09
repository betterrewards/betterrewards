import type { PayeeMethod } from "@betterrewards/core";
import {
  API_PAYOUT_PROVIDERS,
  type ApiPayoutProvider,
  type EnabledPayoutProviders,
  payeeMethodsFor,
  perPayoutProvider,
} from "../../lib/payout-channels";
import type { Database } from "../db/index";
import type { ProviderAdminDeps } from "../provider-admin";
import { providerConfigStore } from "../provider-config";
import type { PayPalEnv } from "./providers/paypal/config";
import { paypalProvider } from "./providers/paypal/provider";
import type { WiseEnv } from "./providers/wise/config";
import { wiseProvider } from "./providers/wise/provider";
import type { PayoutProviderModule } from "./types";

/**
 * Every API payout channel. Keyed by provider, so a channel added to the protocol does not
 * compile until it has a module here. This and `lib/payout-channels.ts` (its client-safe entry)
 * are the only places that list them.
 */
const MODULES = {
  paypal: paypalProvider,
  wise: wiseProvider,
} satisfies {
  readonly [P in ApiPayoutProvider]: PayoutProviderModule<PayoutProviderEnv> & { id: P };
};

/** What any channel may read from the environment: each module's `Env` together. */
export type PayoutProviderEnv = PayPalEnv & WiseEnv;

/** One channel's module with its own types (setup view, save input). */
export type PayoutProviderModuleOf<P extends ApiPayoutProvider> = (typeof MODULES)[P];

export function payoutProvider(
  provider: ApiPayoutProvider,
): PayoutProviderModule<PayoutProviderEnv> {
  return MODULES[provider];
}

/**
 * Which API channels are switched on. Without `env` (no AUTH_SECRET to open credentials), from
 * what the database records alone.
 */
export async function getEnabledPayoutProviders(
  db: Database,
  env: PayoutProviderEnv | null,
): Promise<EnabledPayoutProviders> {
  const entries = await Promise.all(
    API_PAYOUT_PROVIDERS.map(async (provider) => {
      const enabled = env
        ? await MODULES[provider].isEnabled(db, env)
        : ((await providerConfigStore("payout", provider).readState(db))?.enabled ?? false);
      return [provider, enabled] as const;
    }),
  );
  const map = new Map<ApiPayoutProvider, boolean>(entries);
  return perPayoutProvider((provider) => map.get(provider) ?? false);
}

export async function getAvailablePayeeMethods(
  db: Database,
  env: PayoutProviderEnv,
): Promise<readonly PayeeMethod[]> {
  return payeeMethodsFor(await getEnabledPayoutProviders(db, env));
}

/** Every channel's setup view, and the payee methods partners can pick under them. */
export type PayoutProvidersPublicView = {
  [P in ApiPayoutProvider]: Awaited<ReturnType<PayoutProviderModuleOf<P>["admin"]["view"]>>;
} & { availableMethods: readonly PayeeMethod[] };

export async function getPayoutProvidersView(
  deps: ProviderAdminDeps<PayoutProviderEnv>,
): Promise<PayoutProvidersPublicView> {
  const [paypal, wise] = await Promise.all([
    MODULES.paypal.admin.view(deps),
    MODULES.wise.admin.view(deps),
  ]);
  return {
    paypal,
    wise,
    availableMethods: payeeMethodsFor({ paypal: paypal.enabled, wise: wise.enabled }),
  };
}

/** Removes a channel's stored credentials (refuses when the environment manages them). */
export async function disconnectPayoutProvider(
  deps: ProviderAdminDeps<PayoutProviderEnv>,
  provider: ApiPayoutProvider,
  actorUserId: string,
): Promise<void> {
  await MODULES[provider].admin.disconnect?.(deps, actorUserId);
}
