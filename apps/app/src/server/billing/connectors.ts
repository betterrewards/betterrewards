import type { BillingProvider } from "@betterrewards/protocol";
import { BILLING_PROVIDERS, perBillingProvider } from "../../lib/billing-providers";
import type { Database } from "../db/index";
import type { QueueName } from "../queue";
import type { ProviderAdminDeps } from "../provider-admin";
import type { BillingConnection, BillingConnector, WithPlatforms } from "./connector";
import { readBillingPlatformsMap } from "./platforms";
import type { PromotionCodeIssuer } from "./promotion-codes";
import type { AppleIapEnv } from "./providers/apple-iap/config";
import { appleIapConnector } from "./providers/apple-iap/connector";
import type { GooglePlayEnv } from "./providers/google-play/config";
import { googlePlayConnector } from "./providers/google-play/connector";
import type { RevenueCatEnv } from "./providers/revenuecat/config";
import { revenueCatConnector } from "./providers/revenuecat/connector";
import type { StripeCredentialEnv } from "./providers/stripe/credentials";
import { stripeConnector } from "./providers/stripe/connector";

/**
 * Every billing integration. Keyed by provider, so a provider added to the protocol does not
 * compile until it has a connector here. This and `lib/billing-providers.ts` (its client-safe
 * entry) are the only places that list them.
 */
const CONNECTORS = {
  stripe: stripeConnector,
  apple_iap: appleIapConnector,
  google_play: googlePlayConnector,
  revenuecat: revenueCatConnector,
} satisfies { readonly [P in BillingProvider]: BillingConnector<BillingConnectorEnv> & { id: P } };

/** What any provider may read from the environment: each connector's `Env` together. */
export type BillingConnectorEnv = AppleIapEnv & GooglePlayEnv & RevenueCatEnv & StripeCredentialEnv;

/** A connector as the rest of the app uses it, with the whole billing environment. */
export type AnyBillingConnector = BillingConnector<BillingConnectorEnv>;

/** One provider's connector with its own types (setup view, save input, results). */
export type BillingConnectorOf<P extends BillingProvider> = (typeof CONNECTORS)[P];

/** A provider's setup view, with its own type. */
export type BillingViewOf<P extends BillingProvider> = Awaited<
  ReturnType<BillingConnectorOf<P>["admin"]["view"]>
>;

/** Every provider's setup view with the platforms it covers (onboarding shows them all). */
export type BillingViews = { [P in BillingProvider]: WithPlatforms<BillingViewOf<P>> };

/** In display order. */
export function billingConnectors(): readonly AnyBillingConnector[] {
  return BILLING_PROVIDERS.map((provider) => CONNECTORS[provider]);
}

export function billingConnector(provider: BillingProvider): AnyBillingConnector {
  return CONNECTORS[provider];
}

export { isBillingProvider } from "../../lib/billing-providers";

export function billingConnectorForConversion(
  platform: "ios" | "android",
): AnyBillingConnector | undefined {
  return billingConnectors().find((connector) => connector.conversion?.platform === platform);
}

/** The connector that works a queue: its reconciliation or its event inbox. */
export function billingConnectorForQueue(queue: QueueName): AnyBillingConnector | undefined {
  return billingConnectors().find(
    (connector) => connector.sync?.queue === queue || connector.inbox?.queue === queue,
  );
}

/** One value per provider, for every BillingProvider. */
export function perProvider<T>(
  fn: (connector: AnyBillingConnector) => T,
): Record<BillingProvider, T> {
  return perBillingProvider((provider) => fn(CONNECTORS[provider]));
}

/** Every provider's connection, read at once. */
export async function readBillingConnections(
  db: Database,
  env: BillingConnectorEnv | null,
): Promise<Record<BillingProvider, BillingConnection>> {
  const entries = await Promise.all(
    billingConnectors().map(
      async (connector) => [connector.id, await connector.connection(db, env)] as const,
    ),
  );
  const byId = new Map<BillingProvider, BillingConnection>(entries);
  return perProvider((connector) => {
    const connection = byId.get(connector.id);
    if (!connection) throw new Error(`Missing billing connection for ${connector.id}`);
    return connection;
  });
}

/**
 * The program coupon and partner promotion codes: from the first connected provider that keeps
 * them, else null (programs then run without codes in the payment provider).
 */
export async function promotionCodeIssuer(deps: {
  db: Database;
  env: BillingConnectorEnv;
}): Promise<PromotionCodeIssuer | null> {
  for (const connector of billingConnectors()) {
    const issuer = connector.promotionCodes ? await connector.promotionCodes(deps) : null;
    if (issuer) return issuer;
  }
  return null;
}

export async function readBillingViews(
  deps: ProviderAdminDeps<BillingConnectorEnv>,
): Promise<BillingViews> {
  const [platforms, stripe, apple_iap, google_play, revenuecat] = await Promise.all([
    readBillingPlatformsMap(deps.db),
    CONNECTORS.stripe.admin.view(deps),
    CONNECTORS.apple_iap.admin.view(deps),
    CONNECTORS.google_play.admin.view(deps),
    CONNECTORS.revenuecat.admin.view(deps),
  ]);
  return {
    stripe: { ...stripe, platforms: platforms.stripe },
    apple_iap: { ...apple_iap, platforms: platforms.apple_iap },
    google_play: { ...google_play, platforms: platforms.google_play },
    revenuecat: { ...revenuecat, platforms: platforms.revenuecat },
  };
}
