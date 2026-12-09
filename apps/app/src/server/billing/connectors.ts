import type { BillingProvider } from "@betterrewards/protocol";
import type { Database } from "../db/index";
import type { BillingConnection, BillingConnector, BillingConnectorEnv } from "./connector";
import { appleIapConnector } from "./providers/apple-iap/connector";
import { googlePlayConnector } from "./providers/google-play/connector";
import { revenueCatConnector } from "./providers/revenuecat/connector";
import { stripeConnector } from "./providers/stripe/connector";

/**
 * Every billing integration, in the order they are shown. Keyed by provider, so a provider added
 * to the protocol does not compile until it has a connector here. This is the only place that
 * lists them.
 */
const CONNECTORS: { readonly [P in BillingProvider]: BillingConnector & { id: P } } = {
  stripe: stripeConnector,
  apple_iap: appleIapConnector,
  google_play: googlePlayConnector,
  revenuecat: revenueCatConnector,
};

export function billingConnectors(): readonly BillingConnector[] {
  return Object.values(CONNECTORS);
}

export function billingConnector(provider: BillingProvider): BillingConnector {
  return CONNECTORS[provider];
}

/** One value per provider, e.g. each provider's default platforms. */
export function perProvider<T>(fn: (connector: BillingConnector) => T): Record<BillingProvider, T> {
  return {
    stripe: fn(CONNECTORS.stripe),
    apple_iap: fn(CONNECTORS.apple_iap),
    google_play: fn(CONNECTORS.google_play),
    revenuecat: fn(CONNECTORS.revenuecat),
  };
}

/** Every provider's connection, read at once. */
export async function readBillingConnections(
  db: Database,
  env: BillingConnectorEnv | null,
): Promise<Record<BillingProvider, BillingConnection>> {
  const pending = perProvider((connector) => connector.connection(db, env));
  const [stripe, apple_iap, google_play, revenuecat] = await Promise.all([
    pending.stripe,
    pending.apple_iap,
    pending.google_play,
    pending.revenuecat,
  ]);
  return { stripe, apple_iap, google_play, revenuecat };
}
