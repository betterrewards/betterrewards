import {
  API_PAYOUT_PROVIDERS,
  type ApiPayoutProvider,
  type EnabledPayoutProviders,
  payeeMethodsFor,
  perPayoutProvider,
} from "../../lib/payout-channels";
import type { PayeeMethod } from "@betterrewards/core";
import type { Database } from "../db/index";
import { providerConfigStore } from "../provider-config";
import { type PayoutProviderEnv, readPayPalConfig, readWiseConfig } from "./config";
import { createPayPalPayoutClient } from "./paypal";
import type { PayoutProviderClient } from "./types";
import { createWisePayoutClient } from "./wise";

/**
 * What every API payout channel offers the payout service: whether it is switched on, and a
 * client (`PayoutProviderClient`: test, submit, sync, verify webhooks). Each channel's settings
 * live in `config.ts` and its API in its own file; this is the one list the service reads.
 */
export type PayoutProviderModule = {
  id: ApiPayoutProvider;
  /** Switched on with usable credentials. */
  isEnabled(db: Database, env: PayoutProviderEnv): Promise<boolean>;
  /** The channel's client, with whether it is switched on. */
  open(
    deps: { db: Database; env: PayoutProviderEnv; fetch?: typeof fetch },
    options: { webhookPublicKeyPem?: string },
  ): Promise<{ enabled: boolean; client: PayoutProviderClient }>;
};

const MODULES: { readonly [P in ApiPayoutProvider]: PayoutProviderModule & { id: P } } = {
  paypal: {
    id: "paypal",
    isEnabled: async (db, env) => (await readPayPalConfig(db, env)).enabled,
    async open(deps) {
      const config = await readPayPalConfig(deps.db, deps.env);
      return {
        enabled: config.enabled,
        client: createPayPalPayoutClient(config, { fetch: deps.fetch }),
      };
    },
  },
  wise: {
    id: "wise",
    isEnabled: async (db, env) => (await readWiseConfig(db, env)).enabled,
    async open(deps, options) {
      const config = await readWiseConfig(deps.db, deps.env);
      return {
        enabled: config.enabled,
        client: createWisePayoutClient(config, {
          fetch: deps.fetch,
          webhookPublicKeyPem: options.webhookPublicKeyPem,
        }),
      };
    },
  },
};

export function payoutProvider(provider: ApiPayoutProvider): PayoutProviderModule {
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
  const pending = perPayoutProvider(async (provider) =>
    env
      ? MODULES[provider].isEnabled(db, env)
      : ((await providerConfigStore("payout", provider).readState(db))?.enabled ?? false),
  );
  const enabled = await Promise.all(API_PAYOUT_PROVIDERS.map((provider) => pending[provider]));
  return perPayoutProvider((provider) => enabled[API_PAYOUT_PROVIDERS.indexOf(provider)] ?? false);
}

export async function getAvailablePayeeMethods(
  db: Database,
  env: PayoutProviderEnv,
): Promise<readonly PayeeMethod[]> {
  return payeeMethodsFor(await getEnabledPayoutProviders(db, env));
}
