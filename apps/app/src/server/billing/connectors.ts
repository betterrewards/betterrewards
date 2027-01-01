import type { BillingPlatform, BillingProvider } from "../../lib/provider-ids";
import { appStoreFor, BILLING_PROVIDERS, perBillingProvider } from "../../lib/billing-providers";
import type { Database } from "../db/index";
import type { QueueName } from "../queue";
import type { ProviderAdminDeps } from "../provider-admin";
import type { BillingConnection, BillingConnector, WithPlatforms } from "./connector";
import type { BillingConnectorEnv } from "./env";
import { normalizeBillingPlatforms, readBillingPlatformsMap } from "./platforms";
import type { PromotionCodeIssuer } from "./promotion-codes";
import {
  perStoreProvider,
  STORE_PROVIDERS,
  type StoreApis,
  type StoreOffers,
  type StoreProvider,
} from "./store";
import { appStoreConnector } from "./providers/app-store/connector";
import { creemConnector } from "./providers/creem/connector";
import { dodoConnector } from "./providers/dodo/connector";
import { googlePlayConnector } from "./providers/google-play/connector";
import { paddleConnector } from "./providers/paddle/connector";
import { polarConnector } from "./providers/polar/connector";
import { revenueCatConnector } from "./providers/revenuecat/connector";
import { stripeConnector } from "./providers/stripe/connector";
import { waffoConnector } from "./providers/waffo/connector";

/**
 * Every billing integration. Keyed by provider, so a provider added to the protocol does not
 * compile until it has a connector here. This and `lib/billing-providers.ts` (its client-safe
 * entry) are the only places that list them.
 */
const CONNECTORS = {
  stripe: stripeConnector,
  paddle: paddleConnector,
  polar: polarConnector,
  creem: creemConnector,
  dodo: dodoConnector,
  waffo: waffoConnector,
  app_store: appStoreConnector,
  google_play: googlePlayConnector,
  revenuecat: revenueCatConnector,
} satisfies { readonly [P in BillingProvider]: BillingConnector<BillingConnectorEnv> & { id: P } };

export type { BillingConnectorEnv };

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

/** Where customers buy, from the connected providers: the platforms a partner can earn on. */
export async function sellingPlatforms(
  db: Database,
  env: BillingConnectorEnv | null,
): Promise<BillingPlatform[]> {
  const [platforms, connections] = await Promise.all([
    readBillingPlatformsMap(db),
    readBillingConnections(db, env),
  ]);
  return normalizeBillingPlatforms(
    billingConnectors().flatMap(({ id }) => (connections[id].connected ? platforms[id] : [])),
  );
}

/**
 * Whether customers buy in a mobile app, the one place a partner's own code can be typed in.
 * On the web that code is only the last part of the link.
 */
export async function sellsInApp(db: Database, env: BillingConnectorEnv | null): Promise<boolean> {
  return (await sellingPlatforms(db, env)).some((platform) => platform !== "web");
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
  const [platforms, views] = await Promise.all([
    readBillingPlatformsMap(deps.db),
    Promise.all(
      billingConnectors().map(
        async (connector) => [connector.id, await connector.admin.view(deps)] as const,
      ),
    ),
  ]);
  const byId = new Map<BillingProvider, object>(views);
  // Each view came from its own connector's typed `admin.view`, keyed by the same provider list;
  // the mapped result type follows each provider's view without naming providers here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return perBillingProvider((provider) => {
    const view = byId.get(provider);
    if (!view) throw new Error(`Missing billing view for ${provider}`);
    return { ...view, platforms: platforms[provider] };
  }) as BillingViews;
}

/** A store's offer semantics (which product an offer goes on, its plan), from its connector. */
export function storeOffers(provider: StoreProvider): StoreOffers {
  const { store } = CONNECTORS[provider];
  return store.offers;
}

/** The APIs of the stores whose connection is set up. */
export async function resolveStoreApis(
  db: Database,
  env: BillingConnectorEnv,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<StoreApis> {
  const entries = await Promise.all(
    STORE_PROVIDERS.map(async (provider) => {
      const api = await CONNECTORS[provider].store.open(db, env, options);
      return api ? [{ provider, api }] : [];
    }),
  );
  const apis: StoreApis = {};
  for (const { provider, api } of entries.flat()) apis[provider] = api;
  return apis;
}

/** Which stores the catalog import and the offer sync can reach. */
export async function storeConnections(
  db: Database,
  env: BillingConnectorEnv,
): Promise<Record<StoreProvider, boolean>> {
  const apis = await resolveStoreApis(db, env);
  return perStoreProvider((provider) => Boolean(apis[provider]));
}

/**
 * The app's identifiers as the stores' connections know them, per platform, to suggest on the
 * app link page. A store connection that cannot be read is skipped.
 */
export async function storeAppIdentifiers(
  db: Database,
  env: BillingConnectorEnv,
): Promise<Record<"ios" | "android", string | null>> {
  const read = async (platform: "ios" | "android") => {
    const store = STORE_PROVIDERS.find((provider) => provider === appStoreFor(platform));
    return store ? CONNECTORS[store].store.appIdentifier(db, env).catch(() => null) : null;
  };
  const [ios, android] = await Promise.all([read("ios"), read("android")]);
  return { ios, android };
}
