import { liveDiscountProgramIds, shownDiscountBps } from "./discount-live";
import { randomBytes } from "node:crypto";
import {
  availablePayeeMethods,
  createId,
  isProgramOpen,
  nextPayoutDate,
} from "@betterrewards/core";
import { partnerShortLink } from "../../lib/links";
import { constantTimeEqual, type SecretList, sealSecret, unsealSecret } from "../crypto";
import {
  type AggregateReport,
  type BillingIntegration,
  consentAssertionSchema,
  createProtocolClient,
  fetchWellKnown,
  generateKeyPairStrings,
  hashEmailForMatch,
  HEADERS,
  importPrivateKey,
  importPublicKey,
  type InstanceCapabilities,
  type Key,
  type Listing,
  type PartnerIndexEntry,
  type PartnerLinkTicket,
  type PartnerSsoAssertion,
  partnerSsoAssertionSchema,
  type PartnerSummaryResponse,
  PATHS,
  type PayoutProvider,
  pkceChallenge,
  ProtocolError,
  publicKeyFromPrivateKey,
  signToken,
  type UpsertProduct,
  upsertProductSchema,
  verifyRequest,
  verifyToken,
} from "@betterrewards/protocol";
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  ne,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  sum,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type AppleIapEnv, readAppleIapConfig } from "../billing/providers/apple-iap/config";
import { type GooglePlayEnv, readGooglePlayConfig } from "../billing/providers/google-play/config";
import { readBillingPlatformsMap } from "../billing/platforms";
import { type RevenueCatEnv, readRevenueCatConfig } from "../billing/providers/revenuecat/config";
import type { Database } from "../db/index";
import {
  billingProviderConfigs,
  clicks,
  commissionEntries,
  networkApplications,
  networkConnection,
  networkNonces,
  partners,
  payeeDetails,
  payoutProviderConfigs,
  payouts,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  stripeEvents,
  users,
} from "../db/schema/index";
import { DEFAULT_NETWORK_URL, isAllowedNetworkUrl } from "../env";
import {
  type PayoutProviderEnv,
  readPayPalConfig,
  readWiseConfig,
} from "../payout-providers/config";
import { type JobSender, QUEUES } from "../queue";
import type { StripeAccount } from "../billing/providers/stripe/account";
import {
  readStripeCredentials,
  type StripeCredentialEnv,
} from "../billing/providers/stripe/credentials";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { balances } from "./ledger";
import { isPayoutReady } from "./partner-nav";
import { createPartner } from "./partners";

// Optional connection to betterrewards.network. Configured either via one-click OAuth2
// (private key encrypted at rest with AUTH_SECRET) or via NETWORK_PRIVATE_KEY.
// What leaves the instance: product profile, program terms of listed programs, desensitized
// partner email hashes (when enabled), application decisions, daily counts, and real-time
// summaries for already-linked partners. Never customer PII, Stripe ids or payout details.

export { DEFAULT_NETWORK_URL, isAllowedNetworkUrl };

export type NetworkConfig = {
  networkUrl: string;
  privateKey: string;
  /** The key being rotated away from (NETWORK_PREVIOUS_PRIVATE_KEY), until the rotation. */
  previousPrivateKey: string | null;
  appUrl: string;
  /** HMAC key from the network for zero-PII emailHash partner matching. */
  matchKey?: string | null;
};

export type NetworkEnv = {
  NETWORK_URL?: string;
  NETWORK_PRIVATE_KEY?: string;
  NETWORK_PREVIOUS_PRIVATE_KEY?: string;
  APP_URL: string;
  AUTH_SECRET?: string;
  PREVIOUS_AUTH_SECRET?: string;
};

export type CapabilitiesEnv = Partial<
  AppleIapEnv & GooglePlayEnv & PayoutProviderEnv & StripeCredentialEnv & RevenueCatEnv
>;

export type NetworkDeps = {
  fetch?: typeof fetch;
  now?: () => Date;
  authSecret?: string;
  env?: CapabilitiesEnv;
};

const NETWORK_SECRET_PURPOSE = "betterrewards:network-secrets";

/** AES-256-GCM encryption for OAuth-managed network keys and cookies (same pattern as payees). */
export function encryptNetworkSecret(authSecret: string, plaintext: string): string {
  return sealSecret(authSecret, NETWORK_SECRET_PURPOSE, plaintext);
}

export function decryptNetworkSecret(authSecret: SecretList, value: string): string | null {
  return unsealSecret(authSecret, NETWORK_SECRET_PURPOSE, value);
}

export function oauthNetworkOrigin(env: { NETWORK_URL?: string }): string {
  const raw = env.NETWORK_URL?.trim();
  if (!raw) return DEFAULT_NETWORK_URL;
  if (!isAllowedNetworkUrl(raw)) {
    throw new Error(
      `NETWORK_URL must be ${DEFAULT_NETWORK_URL} (only localhost / host.docker.internal overrides are allowed for local testing)`,
    );
  }
  return new URL(raw).origin;
}

/** Env-only config (null when NETWORK_PRIVATE_KEY is unset). Kept for backwards compatibility. */
export function networkConfig(env: {
  NETWORK_URL?: string;
  NETWORK_PRIVATE_KEY?: string;
  NETWORK_PREVIOUS_PRIVATE_KEY?: string;
  APP_URL: string;
}): NetworkConfig | null {
  if (!env.NETWORK_PRIVATE_KEY) return null;
  return {
    networkUrl: oauthNetworkOrigin(env),
    privateKey: env.NETWORK_PRIVATE_KEY,
    previousPrivateKey: env.NETWORK_PREVIOUS_PRIVATE_KEY ?? null,
    appUrl: env.APP_URL,
  };
}

/**
 * Active network config from either NETWORK_PRIVATE_KEY env var OR the OAuth-managed encrypted
 * key stored in `network_connection`. Also resolves `matchKey` when present.
 */
export async function resolveNetworkConfig(
  db: Database,
  env: NetworkEnv,
): Promise<NetworkConfig | null> {
  const secrets: SecretList = [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
  const connection = await getConnection(db);
  const matchKey =
    connection?.matchKeyEncrypted && env.AUTH_SECRET
      ? decryptNetworkSecret(secrets, connection.matchKeyEncrypted)
      : null;
  const fromEnv = networkConfig(env);
  if (fromEnv) return { ...fromEnv, matchKey };
  if (connection?.status === "connected" && connection.privateKeyEncrypted && env.AUTH_SECRET) {
    const privateKey = decryptNetworkSecret(secrets, connection.privateKeyEncrypted);
    if (privateKey) {
      return {
        networkUrl: connection.networkUrl,
        privateKey,
        previousPrivateKey: null,
        appUrl: env.APP_URL,
        matchKey,
      };
    }
  }
  return null;
}

/**
 * The private key matching the public key the network knows: NETWORK_PRIVATE_KEY, or during a
 * rotation NETWORK_PREVIOUS_PRIVATE_KEY (so syncing continues until the owner rotates).
 */
async function signingKey(config: NetworkConfig, registeredPublicKey: string): Promise<string> {
  if ((await publicKeyFromPrivateKey(config.privateKey)) === registeredPublicKey) {
    return config.privateKey;
  }
  if (
    config.previousPrivateKey &&
    (await publicKeyFromPrivateKey(config.previousPrivateKey)) === registeredPublicKey
  ) {
    return config.previousPrivateKey;
  }
  throw new ServiceError(
    "key_mismatch",
    "NETWORK_PRIVATE_KEY is not the registered key. Put the old key in NETWORK_PREVIOUS_PRIVATE_KEY and rotate, or reconnect.",
  );
}

/** Whether this instance uses betterrewards.network at all (it is optional and off by default). */
export async function networkInUse(db: Database, env: NetworkEnv): Promise<boolean> {
  return networkConfig(env) !== null || (await getConnection(db)) !== null;
}

async function getConnection(db: Database) {
  const [row] = await db.select().from(networkConnection);
  return row ?? null;
}

/**
 * Whether a partner may be offered "Connect to the network": linking needs a live connection
 * (not just NETWORK_* env settings) and the match key the network issued when it connected.
 */
export async function partnerNetworkLinkAvailable(
  db: Database,
  config: NetworkConfig | null,
): Promise<boolean> {
  if (!config?.matchKey) return false;
  const connection = await getConnection(db);
  return connection?.status === "connected";
}

function clientFor(
  config: NetworkConfig,
  deps: NetworkDeps,
  instanceId?: string,
  privateKey = config.privateKey,
) {
  return createProtocolClient({
    baseUrl: config.networkUrl,
    privateKey,
    instanceId,
    fetch: deps.fetch,
    now: deps.now,
  });
}

/** Settings → Network. */
export async function networkStatus(db: Database, env: NetworkEnv) {
  const config = await resolveNetworkConfig(db, env);
  const [connection, [productConfig]] = await Promise.all([
    getConnection(db),
    db.select({ businessName: settings.businessName }).from(settings).limit(1),
  ]);
  const publicKey = config ? await publicKeyFromPrivateKey(config.privateKey) : null;
  const previousPublicKey = config?.previousPrivateKey
    ? await publicKeyFromPrivateKey(config.previousPrivateKey).catch(() => null)
    : null;
  return {
    networkUrl: config?.networkUrl ?? oauthNetworkOrigin(env),
    productName: productConfig?.businessName?.trim() || new URL(env.APP_URL).hostname,
    keyConfigured: Boolean(env.NETWORK_PRIVATE_KEY),
    managedByOAuth: Boolean(!env.NETWORK_PRIVATE_KEY && connection?.privateKeyEncrypted),
    enabled: config !== null,
    syncPartnerIndex: connection?.syncPartnerIndex ?? true,
    connection: connection
      ? {
          instanceId: connection.instanceId,
          companyId: connection.companyId,
          productId: connection.productId,
          productSlug: connection.productSlug,
          companyName: connection.companyName,
          productConsoleUrl:
            connection.companyId && connection.productId
              ? new URL(
                  `/companies/${connection.companyId}/products/${connection.productId}`,
                  connection.networkUrl,
                ).toString()
              : null,
          networkUrl: connection.networkUrl,
          status: connection.status,
          keyMatches: connection.publicKey === publicKey,
          /** The old key is configured and still registered: the owner can rotate. */
          canRotate:
            connection.status === "connected" &&
            connection.publicKey !== publicKey &&
            connection.publicKey === previousPublicKey,
          lastSyncAt: connection.lastSyncAt,
          lastError: connection.lastError,
          lastReportDay: connection.lastReportDay,
          connectedAt: connection.connectedAt,
        }
      : null,
    pendingApplications: await db.$count(
      networkApplications,
      eq(networkApplications.status, "pending"),
    ),
  };
}

// --- OAuth2 + PKCE one-click connect ----------------------------------------------------------

export const OAUTH_COOKIE = "br_network_oauth";
export const OAUTH_CALLBACK_PATH = "/api/network/oauth/callback";

/** Step 1: builds the network OAuth2 authorization URL and an encrypted state+PKCE cookie. */
export async function startOAuthConnect(
  db: Database,
  env: Pick<NetworkEnv, "APP_URL" | "NETWORK_URL"> & { AUTH_SECRET: string },
) {
  const state = randomBytes(24).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const challenge = await pkceChallenge(codeVerifier);
  const product = await productSnapshot(db, env.APP_URL);
  const url = new URL(PATHS.oauthAuthorize, oauthNetworkOrigin(env));
  url.searchParams.set("app_url", new URL(env.APP_URL).origin);
  url.searchParams.set("return_url", new URL(OAUTH_CALLBACK_PATH, env.APP_URL).toString());
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("name", product.name);
  if (product.websiteUrl) url.searchParams.set("website_url", product.websiteUrl);
  if (product.logoUrl) url.searchParams.set("logo_url", product.logoUrl);
  const cookieValue = encryptNetworkSecret(
    env.AUTH_SECRET,
    JSON.stringify({ state, codeVerifier }),
  );
  return { url: url.toString(), cookieValue };
}

/**
 * Step 2: validates state + PKCE, registers a fresh Ed25519 key (encrypted in DB unless
 * NETWORK_PRIVATE_KEY env is set), defaults active programs to listed, and syncs immediately.
 */
export async function completeOAuthConnect(
  db: Database,
  env: NetworkEnv & { AUTH_SECRET: string },
  input: { code: string; state: string; cookie: string | undefined; actorUserId: string },
  deps: NetworkDeps = {},
) {
  if (!input.cookie) {
    throw new ServiceError("bad_state", "OAuth session missing or expired; try connecting again");
  }
  const decrypted = decryptNetworkSecret(env.AUTH_SECRET, input.cookie);
  let parsed: unknown = null;
  try {
    parsed = decrypted ? JSON.parse(decrypted) : null;
  } catch {
    parsed = null;
  }
  const stored =
    typeof parsed === "object" && parsed !== null
      ? {
          state: "state" in parsed ? parsed.state : undefined,
          codeVerifier: "codeVerifier" in parsed ? parsed.codeVerifier : undefined,
        }
      : {};
  if (
    typeof stored.state !== "string" ||
    typeof stored.codeVerifier !== "string" ||
    !input.state ||
    !constantTimeEqual(stored.state, input.state)
  ) {
    throw new ServiceError("bad_state", "OAuth state mismatch; try connecting again");
  }

  const existing = await getConnection(db);
  if (existing?.status === "connected") {
    throw new ServiceError("already_connected", "Already connected; disconnect first");
  }

  const networkUrl = oauthNetworkOrigin(env);
  let privateKey: string;
  let publicKey: string;
  let privateKeyEncrypted: string | null = null;
  if (env.NETWORK_PRIVATE_KEY) {
    privateKey = env.NETWORK_PRIVATE_KEY;
    publicKey = await publicKeyFromPrivateKey(privateKey);
  } else {
    const pair = await generateKeyPairStrings();
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
    privateKeyEncrypted = encryptNetworkSecret(env.AUTH_SECRET, privateKey);
  }

  const product = await productSnapshot(db, env.APP_URL);
  const resolved: NetworkConfig = {
    networkUrl,
    privateKey,
    previousPrivateKey: null,
    appUrl: env.APP_URL,
  };
  const client = clientFor(resolved, deps);
  let exchanged: Awaited<ReturnType<typeof client.exchangeOAuth>>;
  try {
    exchanged = await client.exchangeOAuth({
      code: input.code,
      codeVerifier: stored.codeVerifier,
      publicKey,
      appUrl: env.APP_URL,
      name: product.name,
    });
  } catch (error) {
    if (error instanceof ProtocolError) throw new ServiceError(error.code, error.message);
    throw error;
  }

  const values = {
    networkUrl,
    instanceId: exchanged.instanceId,
    companyId: exchanged.companyId,
    productId: exchanged.productId,
    productSlug: exchanged.productSlug,
    companyName: exchanged.companyName,
    publicKey,
    privateKeyEncrypted,
    matchKeyEncrypted: encryptNetworkSecret(env.AUTH_SECRET, exchanged.matchKey),
    status: "connected" as const,
    applicationsCursor: "0",
    claimsCursor: "0",
    productHash: null,
    capabilitiesHash: null,
    listingsHash: null,
    partnersIndexHash: null,
    lastError: null,
  };
  await db
    .insert(networkConnection)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: networkConnection.id, set: values });

  // Default all active programs to listed when connecting via one-click OAuth (owner can opt out).
  await db.update(programs).set({ networkListed: true }).where(eq(programs.status, "active"));

  await recordAudit(db, {
    type: "network.connected",
    actorUserId: input.actorUserId,
    data: {
      networkUrl,
      instanceId: exchanged.instanceId,
      companyId: exchanged.companyId,
      productId: exchanged.productId,
      productSlug: exchanged.productSlug,
      companyName: exchanged.companyName,
      method: "oauth",
    },
  });

  // Push product, capabilities, listings and partner index immediately (worker retries on failure).
  const fullConfig: NetworkConfig = { ...resolved, matchKey: exchanged.matchKey };
  await syncNetwork(db, fullConfig, {
    ...deps,
    authSecret: env.AUTH_SECRET,
    env: { ...deps.env, ...env },
  }).catch(() => undefined);
  return {
    instanceId: exchanged.instanceId,
    companyId: exchanged.companyId,
    productId: exchanged.productId,
    productSlug: exchanged.productSlug,
    companyName: exchanged.companyName,
  };
}

/** Toggle whether desensitized partner email hashes are synced for zero-PII matching on Network. */
export async function setSyncPartnerIndex(
  db: Database,
  enabled: boolean,
  actorUserId: string,
): Promise<void> {
  const connection = await getConnection(db);
  if (!connection) throw notFound("Network connection");
  await db
    .update(networkConnection)
    .set({ syncPartnerIndex: enabled, partnersIndexHash: null })
    .where(eq(networkConnection.id, 1));
  await recordAudit(db, {
    type: "network.sync_partner_index",
    actorUserId,
    data: { enabled },
  });
}

/** Triggers an immediate background sync when connected; safe no-op otherwise. */
export async function enqueueNetworkSync(db: Database, jobs: JobSender): Promise<void> {
  const connection = await getConnection(db);
  if (connection?.status !== "connected") return;
  await jobs.send(QUEUES.networkSync, {}, { singletonKey: "network-sync" });
}

/** Registers this instance with the network using a one-time code from the company console. */
export async function connectNetwork(
  db: Database,
  config: NetworkConfig | null,
  input: { code: string; actorUserId: string },
  deps: NetworkDeps = {},
) {
  if (!config) {
    throw new ServiceError("network_off", "Set NETWORK_PRIVATE_KEY first");
  }
  const existing = await getConnection(db);
  if (existing?.status === "connected") {
    throw new ServiceError("already_connected", "Already connected; disconnect first");
  }
  const product = await productSnapshot(db, config.appUrl);
  const publicKey = await publicKeyFromPrivateKey(config.privateKey);
  const client = clientFor(config, deps);
  let registered: Awaited<ReturnType<typeof client.register>>;
  try {
    registered = await client.register({
      code: input.code.trim().toUpperCase(),
      publicKey,
      appUrl: config.appUrl,
      name: product.name,
    });
  } catch (error) {
    if (error instanceof ProtocolError) throw new ServiceError(error.code, error.message);
    throw error;
  }
  const values = {
    networkUrl: config.networkUrl,
    instanceId: registered.instanceId,
    companyId: registered.companyId,
    productId: registered.productId,
    productSlug: registered.productSlug,
    companyName: registered.companyName,
    publicKey,
    privateKeyEncrypted: null,
    matchKeyEncrypted:
      registered.matchKey && deps.authSecret
        ? encryptNetworkSecret(deps.authSecret, registered.matchKey)
        : null,
    status: "connected" as const,
    applicationsCursor: "0",
    claimsCursor: "0",
    productHash: null,
    capabilitiesHash: null,
    listingsHash: null,
    partnersIndexHash: null,
    lastError: null,
  };
  await db
    .insert(networkConnection)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: networkConnection.id, set: values });
  await recordAudit(db, {
    type: "network.connected",
    actorUserId: input.actorUserId,
    data: {
      networkUrl: config.networkUrl,
      instanceId: registered.instanceId,
      companyId: registered.companyId,
      productId: registered.productId,
      productSlug: registered.productSlug,
      companyName: registered.companyName,
    },
  });
  return {
    instanceId: registered.instanceId,
    companyId: registered.companyId,
    productId: registered.productId,
    productSlug: registered.productSlug,
    companyName: registered.companyName,
  };
}

export async function disconnectNetwork(
  db: Database,
  config: NetworkConfig | null,
  actorUserId: string,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!connection || connection.status !== "connected") throw notFound("Network connection");
  if (config) {
    try {
      const key = await signingKey(config, connection.publicKey);
      await clientFor(config, deps, connection.instanceId, key).disconnect();
    } catch (error) {
      // A revoked or unreachable network, or a lost key, should not keep the owner connected.
      const expected =
        error instanceof ProtocolError ||
        error instanceof TypeError ||
        error instanceof ServiceError;
      if (!expected) throw error;
    }
  }
  await db
    .update(networkConnection)
    .set({ status: "disconnected" })
    .where(eq(networkConnection.id, 1));
  await recordAudit(db, { type: "network.disconnected", actorUserId });
}

/** Programs the owner chose to list, in the protocol's shape. */
export async function listingsToPublish(db: Database, at = new Date()): Promise<Listing[]> {
  const rows = await db
    .select()
    .from(programs)
    .where(
      and(
        eq(programs.status, "active"),
        eq(programs.networkListed, true),
        or(isNull(programs.endsAt), gt(programs.endsAt, at)),
      ),
    )
    .orderBy(asc(programs.createdAt))
    .limit(100);
  const liveDiscounts = await liveDiscountProgramIds(db, rows);
  return rows.map((program) => ({
    programId: program.id,
    name: program.name,
    description: program.description?.slice(0, 2000) ?? null,
    rate:
      program.rateType === "percent"
        ? { type: "percent", bps: program.rateBps ?? 0 }
        : {
            type: "flat",
            amount: program.rateAmount ?? 1,
            currency: program.rateCurrency ?? "usd",
          },
    duration:
      program.durationKind === "fixed_months"
        ? { kind: "fixed_months", months: program.durationMonths ?? 1 }
        : { kind: program.durationKind },
    holdDays: program.holdDays,
    attributionWindowDays: program.attributionWindowDays,
    // Only a discount checkout can give is listed (see discount-live).
    discountBps: shownDiscountBps(program, liveDiscounts),
    appleOffer: Boolean(program.appleOfferId?.trim()),
    googlePlayOffer: Boolean(program.googlePlayOfferId?.trim()),
    landingUrl: program.destinationUrl,
  }));
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}

function isUnsupportedEndpoint(error: unknown): boolean {
  return error instanceof ProtocolError && error.status === 404 && error.code === "not_found";
}

const PRODUCT_FIELD_LABELS: Record<string, string> = {
  name: "Product name",
  websiteUrl: "Website",
  logoUrl: "Logo URL",
  about: "About your product",
};

/**
 * The product the network shows for this instance, from Settings. A value the network would
 * refuse (saved before the current limits) is reported by its Settings label instead of a raw
 * validation error, so the owner knows what to fix.
 */
export function productSnapshotFromSettings(
  row:
    | {
        businessName?: string | null;
        websiteUrl?: string | null;
        logoUrl?: string | null;
        about?: string | null;
      }
    | undefined,
  appUrl: string,
): UpsertProduct {
  const parsed = upsertProductSchema.safeParse({
    name: row?.businessName?.trim() || new URL(appUrl).hostname,
    websiteUrl: row?.websiteUrl?.trim() || null,
    logoUrl: row?.logoUrl?.trim() || null,
    about: row?.about?.trim() || null,
  });
  if (parsed.success) return parsed.data;
  const fields = [
    ...new Set(
      parsed.error.issues.map((issue) => PRODUCT_FIELD_LABELS[String(issue.path[0])] ?? "Product"),
    ),
  ];
  throw new ServiceError(
    "invalid_product_settings",
    `Fix ${fields.join(", ")} in Settings before connecting to the network.`,
  );
}

async function productSnapshot(db: Database, appUrl: string): Promise<UpsertProduct> {
  const [row] = await db.select().from(settings).limit(1);
  return productSnapshotFromSettings(row, appUrl);
}

/**
 * Verified runtime integration & payout capabilities of this instance. Derived exclusively from
 * real configured providers and verification checks so partners see accurate platform support.
 */
export async function instanceCapabilitiesSnapshot(
  db: Database,
  deps: Pick<NetworkDeps, "authSecret" | "env"> = {},
): Promise<InstanceCapabilities> {
  const authSecret = deps.env?.AUTH_SECRET ?? deps.authSecret;
  const fullEnv = authSecret
    ? {
        AUTH_SECRET: authSecret,
        PREVIOUS_AUTH_SECRET: deps.env?.PREVIOUS_AUTH_SECRET,
        STRIPE_API_KEY: deps.env?.STRIPE_API_KEY,
        STRIPE_WEBHOOK_SECRET: deps.env?.STRIPE_WEBHOOK_SECRET,
        APPLE_IAP_KEY_ID: deps.env?.APPLE_IAP_KEY_ID,
        APPLE_IAP_ISSUER_ID: deps.env?.APPLE_IAP_ISSUER_ID,
        APPLE_IAP_BUNDLE_ID: deps.env?.APPLE_IAP_BUNDLE_ID,
        APPLE_IAP_PRIVATE_KEY: deps.env?.APPLE_IAP_PRIVATE_KEY,
        APPLE_IAP_MODE: deps.env?.APPLE_IAP_MODE ?? ("sandbox" as const),
        GOOGLE_PLAY_PACKAGE_NAME: deps.env?.GOOGLE_PLAY_PACKAGE_NAME,
        GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: deps.env?.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
        GOOGLE_PLAY_WEBHOOK_TOKEN: deps.env?.GOOGLE_PLAY_WEBHOOK_TOKEN,
        GOOGLE_PLAY_MODE: deps.env?.GOOGLE_PLAY_MODE ?? ("sandbox" as const),
        REVENUECAT_WEBHOOK_SECRET: deps.env?.REVENUECAT_WEBHOOK_SECRET,
        REVENUECAT_MODE: deps.env?.REVENUECAT_MODE ?? ("sandbox" as const),
        PAYPAL_CLIENT_ID: deps.env?.PAYPAL_CLIENT_ID,
        PAYPAL_CLIENT_SECRET: deps.env?.PAYPAL_CLIENT_SECRET,
        PAYPAL_WEBHOOK_ID: deps.env?.PAYPAL_WEBHOOK_ID,
        PAYPAL_MODE: deps.env?.PAYPAL_MODE ?? ("sandbox" as const),
        WISE_API_TOKEN: deps.env?.WISE_API_TOKEN,
        WISE_PROFILE_ID: deps.env?.WISE_PROFILE_ID,
        WISE_SCA_PRIVATE_KEY: deps.env?.WISE_SCA_PRIVATE_KEY,
        WISE_SOURCE_CURRENCY: deps.env?.WISE_SOURCE_CURRENCY,
        WISE_MODE: deps.env?.WISE_MODE ?? ("sandbox" as const),
      }
    : null;

  const [[config], stripeEventCount, clickReferralCount, platforms] = await Promise.all([
    db.select().from(settings).limit(1),
    db.$count(stripeEvents),
    db.$count(referrals, eq(referrals.source, "click")),
    readBillingPlatformsMap(db),
  ]);

  const billing: BillingIntegration[] = [];

  // 1. Stripe (Web)
  const stripeCreds = fullEnv ? await readStripeCredentials(db, fullEnv) : null;
  const stripeKey = stripeCreds?.apiKey ?? deps.env?.STRIPE_API_KEY ?? null;
  const stripeConfigured = Boolean(
    stripeKey || config?.stripeApiKeyEncrypted || config?.stripePermissions?.keyValid === true,
  );
  if (stripeConfigured) {
    const isTestKey = stripeKey
      ? stripeKey.startsWith("rk_test_") || stripeKey.startsWith("sk_test_")
      : false;
    const stripeVerified =
      config?.stripePermissions?.keyValid === true &&
      (config.stripePermissions.webhookVerified === true || stripeEventCount > 0);
    billing.push({
      provider: "stripe",
      mode: isTestKey ? "sandbox" : "live",
      verified: stripeVerified,
      platforms: platforms.stripe,
    });
  }

  // 2. Apple App Store (iOS), Google Play (Android) and RevenueCat (cross-platform)
  if (fullEnv) {
    const [apple, googlePlay, revenueCat] = await Promise.all([
      readAppleIapConfig(db, fullEnv),
      readGooglePlayConfig(db, fullEnv),
      readRevenueCatConfig(db, fullEnv),
    ]);
    if (apple.enabled) {
      billing.push({
        provider: "apple_iap",
        mode: apple.mode,
        verified: true,
        platforms: platforms.apple_iap,
      });
    }
    if (googlePlay.enabled) {
      billing.push({
        provider: "google_play",
        mode: googlePlay.mode,
        verified: true,
        platforms: platforms.google_play,
      });
    }
    if (revenueCat.enabled) {
      billing.push({
        provider: "revenuecat",
        mode: revenueCat.mode,
        verified: true,
        platforms: platforms.revenuecat,
      });
    }
  } else {
    const rows = await db
      .select({
        provider: billingProviderConfigs.provider,
        mode: billingProviderConfigs.mode,
      })
      .from(billingProviderConfigs)
      .where(eq(billingProviderConfigs.enabled, true));
    for (const row of rows) {
      billing.push({
        provider: row.provider,
        mode: row.mode === "live" ? "live" : "sandbox",
        verified: true,
        platforms: platforms[row.provider],
      });
    }
  }

  // 3. Payout channels & partner-visible payout methods
  let paypalEnabled = false;
  let wiseEnabled = false;
  if (fullEnv) {
    const [paypal, wise] = await Promise.all([
      readPayPalConfig(db, fullEnv),
      readWiseConfig(db, fullEnv),
    ]);
    paypalEnabled = paypal.enabled;
    wiseEnabled = wise.enabled;
  } else {
    const rows = await db
      .select({ provider: payoutProviderConfigs.provider })
      .from(payoutProviderConfigs)
      .where(eq(payoutProviderConfigs.enabled, true));
    paypalEnabled = rows.some((row) => row.provider === "paypal");
    wiseEnabled = rows.some((row) => row.provider === "wise");
  }
  const automatedProviders: PayoutProvider[] = [
    ...(paypalEnabled ? (["paypal"] as const) : []),
    ...(wiseEnabled ? (["wise"] as const) : []),
  ];

  return {
    billing,
    tracking: {
      webSnippetVerified: Boolean(config?.installVerifiedAt) || clickReferralCount > 0,
      webAttributionVerified: Boolean(config?.attributionVerifiedAt) || clickReferralCount > 0,
    },
    payouts: {
      methods: [...availablePayeeMethods({ paypal: paypalEnabled, wise: wiseEnabled })],
      automatedProviders,
      payoutDay: config?.payoutDay ?? null,
    },
    autoApprovePartners: Boolean(config?.autoApprovePartners),
  };
}

async function partnersIndexToPublish(
  db: Database,
  matchKey: string,
  enabled: boolean,
): Promise<PartnerIndexEntry[]> {
  if (!enabled) return [];
  const rows = await db
    .select({
      partnerId: partners.id,
      programId: partners.programId,
      email: partners.email,
      status: partners.status,
      linkedProfileId: partners.networkProfileId,
    })
    .from(partners)
    .where(and(inArray(partners.status, ["approved", "suspended"]), isNull(partners.leftAt)))
    .orderBy(asc(partners.createdAt))
    .limit(10_000);
  const entries: PartnerIndexEntry[] = [];
  for (const row of rows) {
    if (row.status !== "approved" && row.status !== "suspended") continue;
    entries.push({
      partnerId: row.partnerId,
      programId: row.programId,
      emailHash: await hashEmailForMatch(matchKey, row.email),
      status: row.status,
      linkedProfileId: row.linkedProfileId,
    });
  }
  return entries;
}

/**
 * One sync round (immediate on changes + periodic worker fallback):
 * 1. Push product snapshot, changed listings and desensitized partner emailHash index.
 * 2. Pull new applications and partner claims from the network.
 * 3. Send pending application decisions.
 */
export async function syncNetwork(
  db: Database,
  config: NetworkConfig | null,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") return { skipped: true as const };
  const now = deps.now ?? (() => new Date());
  try {
    const client = clientFor(
      config,
      deps,
      connection.instanceId,
      await signingKey(config, connection.publicKey),
    );

    // 1a. Product profile snapshot
    const product = await productSnapshot(db, config.appUrl);
    const productHash = await sha256(JSON.stringify(product));
    if (productHash !== connection.productHash) {
      await client.upsertProduct(product);
      await db.update(networkConnection).set({ productHash }).where(eq(networkConnection.id, 1));
    }

    // 1b. Instance capabilities snapshot (billing, tracking, payout methods, approval mode)
    const capabilities = await instanceCapabilitiesSnapshot(db, deps);
    const capabilitiesHash = await sha256(JSON.stringify(capabilities));
    if (capabilitiesHash !== connection.capabilitiesHash) {
      try {
        await client.upsertCapabilities(capabilities);
        await db
          .update(networkConnection)
          .set({ capabilitiesHash })
          .where(eq(networkConnection.id, 1));
      } catch (error) {
        if (!isUnsupportedEndpoint(error)) throw error;
      }
    }

    // 1c. Listed programs
    const listings = await listingsToPublish(db, now());
    const hash = await sha256(JSON.stringify(listings));
    let published = false;
    if (hash !== connection.listingsHash) {
      await client.upsertListings({ listings });
      await db
        .update(networkConnection)
        .set({ listingsHash: hash })
        .where(eq(networkConnection.id, 1));
      published = true;
    }

    // 1c. Desensitized partner emailHash index (for zero-PII partner matching on Network)
    const matchKey =
      config.matchKey ??
      (connection.matchKeyEncrypted && deps.authSecret
        ? decryptNetworkSecret(deps.authSecret, connection.matchKeyEncrypted)
        : null);
    let claimed = 0;
    if (matchKey) {
      // Pull claims first so newly linked partners reflect in the index immediately.
      let claimsCursor = connection.claimsCursor;
      for (let page = 0; page < 20; page++) {
        let result: Awaited<ReturnType<typeof client.pullClaims>>;
        try {
          result = await client.pullClaims(claimsCursor);
        } catch (error) {
          if (isUnsupportedEndpoint(error)) break;
          throw error;
        }
        if (result.claims.length > 0) {
          const unlinked = await db
            .select({ id: partners.id, email: partners.email, programId: partners.programId })
            .from(partners)
            .where(and(isNull(partners.networkProfileId), isNull(partners.leftAt)));
          const byHash = new Map<string, { id: string; programId: string }[]>();
          for (const row of unlinked) {
            const h = await hashEmailForMatch(matchKey, row.email);
            const list = byHash.get(h) ?? [];
            list.push({ id: row.id, programId: row.programId });
            byHash.set(h, list);
          }
          for (const claim of result.claims) {
            const matches = byHash.get(claim.emailHash) ?? [];
            const linkedIds: string[] = [];
            for (const match of matches) {
              const updated = await db
                .update(partners)
                .set({ networkProfileId: claim.profileId })
                .where(and(eq(partners.id, match.id), isNull(partners.networkProfileId)))
                .returning({ id: partners.id });
              if (updated.length > 0) linkedIds.push(match.id);
            }
            if (linkedIds.length > 0) {
              claimed += linkedIds.length;
              await recordAudit(db, {
                type: "network.partner_claimed",
                subjectType: "network_profile",
                subjectId: claim.profileId,
                data: { claimId: claim.claimId, partners: linkedIds },
              });
            }
          }
        }
        claimsCursor = result.cursor;
        await db.update(networkConnection).set({ claimsCursor }).where(eq(networkConnection.id, 1));
        if (result.claims.length < 100) break;
      }

      const partnerIndex = await partnersIndexToPublish(db, matchKey, connection.syncPartnerIndex);
      const indexHash = await sha256(JSON.stringify(partnerIndex));
      if (indexHash !== connection.partnersIndexHash) {
        try {
          await client.upsertPartnersIndex({ partners: partnerIndex });
          await db
            .update(networkConnection)
            .set({ partnersIndexHash: indexHash })
            .where(eq(networkConnection.id, 1));
        } catch (error) {
          if (!isUnsupportedEndpoint(error)) throw error;
        }
      }
    }

    let cursor = connection.applicationsCursor;
    let received = 0;
    for (let page = 0; page < 20; page++) {
      const result = await client.pullApplications(cursor);
      if (result.applications.length > 0) {
        const known = await db
          .select({ id: programs.id })
          .from(programs)
          .where(inArray(programs.id, [...new Set(result.applications.map((a) => a.programId))]));
        const programIds = new Set(known.map((row) => row.id));
        const rows = result.applications
          .filter((application) => programIds.has(application.programId))
          .map((application) => ({
            id: application.applicationId,
            programId: application.programId,
            profileId: application.profileId,
            displayName: application.displayName,
            verified: application.verified,
            channels: application.channels.map((c) => ({ url: c.url, type: c.type ?? "Other" })),
            note: application.note,
            reputation: application.reputation ?? null,
            appliedAt: new Date(application.createdAt),
          }));
        if (rows.length) await db.insert(networkApplications).values(rows).onConflictDoNothing();
        received += rows.length;
      }
      cursor = result.cursor;
      await db
        .update(networkConnection)
        .set({ applicationsCursor: cursor })
        .where(eq(networkConnection.id, 1));
      if (result.applications.length < 100) break;
    }

    const decisions = await db
      .select({ id: networkApplications.id, status: networkApplications.status })
      .from(networkApplications)
      .where(
        and(
          inArray(networkApplications.status, ["approved", "rejected"]),
          isNull(networkApplications.decisionSentAt),
        ),
      )
      .limit(100);
    for (const decision of decisions) {
      if (decision.status === "pending") continue;
      try {
        await client.decide(decision.id, { decision: decision.status });
      } catch (error) {
        // Withdrawn on the network meanwhile: nothing more to send.
        if (!(error instanceof ProtocolError) || (error.status !== 404 && error.status !== 409)) {
          throw error;
        }
      }
      await db
        .update(networkApplications)
        .set({ decisionSentAt: now() })
        .where(eq(networkApplications.id, decision.id));
    }

    await db
      .update(networkConnection)
      .set({ lastSyncAt: now(), lastError: null })
      .where(eq(networkConnection.id, 1));
    return { skipped: false as const, published, received, claimed, decisions: decisions.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db
      .update(networkConnection)
      .set({ lastSyncAt: now(), lastError: message.slice(0, 500) })
      .where(eq(networkConnection.id, 1));
    throw error;
  }
}

/** The owner approves or rejects a network application; the next sync tells the network. */
/**
 * The owner approves or rejects a network application; the next sync tells the network. When
 * the partner already shared their details for another program here, approval creates the
 * membership right away. Returns the ids of partners created.
 */
export async function decideNetworkApplication(
  db: Database,
  input: { id: string; decision: "approved" | "rejected"; actorUserId: string },
  now = new Date(),
  account: StripeAccount | null = null,
): Promise<{ created: string[] }> {
  if (input.decision === "approved") {
    const [target] = await db
      .select({ status: programs.status, endsAt: programs.endsAt })
      .from(networkApplications)
      .innerJoin(programs, eq(programs.id, networkApplications.programId))
      .where(eq(networkApplications.id, input.id));
    if (target && !isProgramOpen(target, now)) {
      throw new ServiceError("program_closed", "This program has ended. Restore it first.");
    }
  }
  const updated = await db
    .update(networkApplications)
    .set({ status: input.decision, decidedAt: now, decidedByUserId: input.actorUserId })
    .where(and(eq(networkApplications.id, input.id), eq(networkApplications.status, "pending")))
    .returning({ profileId: networkApplications.profileId });
  const application = updated[0];
  if (!application) throw notFound("Pending application");
  await recordAudit(db, {
    type: `network_application.${input.decision}`,
    actorUserId: input.actorUserId,
    subjectType: "network_application",
    subjectId: input.id,
  });
  if (input.decision !== "approved") return { created: [] };
  const [known] = await db
    .select({ email: partners.email, name: partners.name })
    .from(partners)
    .where(eq(partners.networkProfileId, application.profileId))
    .limit(1);
  if (!known) return { created: [] };
  return {
    created: await linkApprovedApplications(db, account, {
      profileId: application.profileId,
      email: known.email,
      name: known.name,
      now,
    }),
  };
}

/**
 * Turns every approved, not yet linked network application of a profile into a membership
 * (one partner row per program), reusing a membership the same email already has in that
 * program. Returns the ids of partners created.
 */
async function linkApprovedApplications(
  db: Database,
  account: StripeAccount | null,
  input: { profileId: string; email: string; name: string; now: Date },
): Promise<string[]> {
  const approved = await db
    .select()
    .from(networkApplications)
    .where(
      and(
        eq(networkApplications.profileId, input.profileId),
        eq(networkApplications.status, "approved"),
        isNull(networkApplications.partnerId),
      ),
    )
    .orderBy(asc(networkApplications.decidedAt));
  const created: string[] = [];
  for (const application of approved) {
    const [existing] = await db
      .select({ id: partners.id })
      .from(partners)
      .where(
        and(
          eq(partners.programId, application.programId),
          sql`(${partners.networkProfileId} = ${input.profileId} or lower(${partners.email}) = ${input.email})`,
        ),
      );
    let partnerId = existing?.id;
    if (partnerId) {
      await db
        .update(partners)
        .set({ networkProfileId: input.profileId })
        .where(and(eq(partners.id, partnerId), isNull(partners.networkProfileId)));
    } else {
      // Left unlinked if the program closed after approval; sharing again after a restore links it.
      const [program] = await db
        .select({ status: programs.status, endsAt: programs.endsAt })
        .from(programs)
        .where(eq(programs.id, application.programId));
      if (!program || !isProgramOpen(program, input.now)) continue;
      partnerId = await createPartner(
        db,
        account,
        {
          name: input.name,
          email: input.email,
          programId: application.programId,
          externalId: null,
          approve: true,
        },
        application.decidedByUserId,
        input.now,
      );
      await db
        .update(partners)
        .set({ networkProfileId: input.profileId, applicationNote: application.note })
        .where(eq(partners.id, partnerId));
      created.push(partnerId);
    }
    await db
      .update(networkApplications)
      .set({ partnerId })
      .where(eq(networkApplications.id, application.id));
  }
  return created;
}

/** Rotates to NETWORK_PRIVATE_KEY, signing the change with NETWORK_PREVIOUS_PRIVATE_KEY. */
export async function rotateNetworkKey(
  db: Database,
  config: NetworkConfig | null,
  actorUserId: string,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const publicKey = await publicKeyFromPrivateKey(config.privateKey);
  if (connection.publicKey === publicKey) {
    throw new ServiceError("already_current", "NETWORK_PRIVATE_KEY is already registered");
  }
  const oldKey = await signingKey(config, connection.publicKey);
  try {
    await clientFor(config, deps, connection.instanceId, oldKey).rotateKey({ publicKey });
  } catch (error) {
    if (error instanceof ProtocolError) throw new ServiceError(error.code, error.message);
    throw error;
  }
  await db.update(networkConnection).set({ publicKey }).where(eq(networkConnection.id, 1));
  await recordAudit(db, { type: "network.key_rotated", actorUserId });
}

export async function listNetworkApplications(db: Database) {
  return db
    .select({
      application: networkApplications,
      programName: programs.name,
    })
    .from(networkApplications)
    .innerJoin(programs, eq(programs.id, networkApplications.programId))
    .orderBy(asc(networkApplications.status), asc(networkApplications.appliedAt))
    .limit(200);
}

// --- Daily report ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** Counts for one UTC day, plus lifetime counts for partners who shared their profile. */
export async function buildReport(
  db: Database,
  instanceId: string,
  periodStart: Date,
): Promise<AggregateReport> {
  const periodEnd = new Date(periodStart.getTime() + DAY_MS);
  const inPeriod = (column: AnyPgColumn) => and(gte(column, periodStart), lt(column, periodEnd));

  const [clickCount] = await db
    .select({ n: count() })
    .from(clicks)
    .where(and(inPeriod(clicks.createdAt), eq(clicks.isBot, false), ne(clicks.source, "code")));
  const [referralCount] = await db
    .select({ n: count() })
    .from(referrals)
    .where(inPeriod(referrals.createdAt));
  const active = await db.execute<{ n: number }>(sql`
    select count(distinct partner_id)::int as n from (
      select partner_id from ${clicks} where ${clicks.createdAt} >= ${periodStart} and ${clicks.createdAt} < ${periodEnd} and not ${clicks.isBot}
      union select partner_id from ${referrals} where ${referrals.createdAt} >= ${periodStart} and ${referrals.createdAt} < ${periodEnd}
    ) p`);
  const earned = await db
    .select({ currency: commissionEntries.currency, total: sum(commissionEntries.amount) })
    .from(commissionEntries)
    .where(and(eq(commissionEntries.kind, "earning"), inPeriod(commissionEntries.createdAt)))
    .groupBy(commissionEntries.currency);
  const paid = await db
    .select({ currency: commissionEntries.currency, total: sum(commissionEntries.amount) })
    .from(commissionEntries)
    .where(and(isNotNull(commissionEntries.paidAt), inPeriod(commissionEntries.paidAt)))
    .groupBy(commissionEntries.currency);
  const currencies = [...new Set([...earned, ...paid].map((row) => row.currency))].toSorted();
  const amount = (rows: typeof earned, currency: string) =>
    Math.max(0, Number(rows.find((row) => row.currency === currency)?.total ?? 0));

  // Lifetime counts (no amounts) for partners linked to a network profile.
  const linked = await db
    .select({ id: partners.id, profileId: partners.networkProfileId })
    .from(partners)
    .where(isNotNull(partners.networkProfileId));
  const partnerStats: AggregateReport["partners"] = [];
  for (const partner of linked) {
    const [refs] = await db
      .select({
        total: count(),
        active: count(sql`case when ${referrals.subscriptionEndedAt} is null then 1 end`),
      })
      .from(referrals)
      .where(eq(referrals.partnerId, partner.id));
    const [entries] = await db
      .select({
        approved: count(
          sql`case when ${commissionEntries.state} in ('approved', 'paid') then 1 end`,
        ),
        voided: count(sql`case when ${commissionEntries.state} = 'void' then 1 end`),
      })
      .from(commissionEntries)
      .where(
        and(eq(commissionEntries.partnerId, partner.id), eq(commissionEntries.kind, "earning")),
      );
    // A partner in several programs reports once, with the programs added up.
    const profileId = partner.profileId ?? "";
    const current = partnerStats.find((row) => row.profileId === profileId);
    const row = current ?? {
      profileId,
      referrals: 0,
      activeCustomers: 0,
      approvedCommissions: 0,
      voidedCommissions: 0,
    };
    row.referrals += refs?.total ?? 0;
    row.activeCustomers += refs?.active ?? 0;
    row.approvedCommissions += entries?.approved ?? 0;
    row.voidedCommissions += entries?.voided ?? 0;
    if (!current) partnerStats.push(row);
  }

  return {
    instanceId,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    clicks: clickCount?.n ?? 0,
    referrals: referralCount?.n ?? 0,
    activePartners: active.rows[0]?.n ?? 0,
    commissions: currencies.map((currency) => ({
      currency,
      earned: amount(earned, currency),
      paid: amount(paid, currency),
    })),
    partners: partnerStats,
  };
}

/** Sends reports for finished UTC days not sent yet (at most the last 7). */
export async function reportToNetwork(
  db: Database,
  config: NetworkConfig | null,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") return { sent: 0 };
  const now = (deps.now ?? (() => new Date()))();
  const today = new Date(`${dayKey(now)}T00:00:00.000Z`);
  let day = new Date(today.getTime() - 7 * DAY_MS);
  if (connection.lastReportDay) {
    const next = new Date(new Date(`${connection.lastReportDay}T00:00:00.000Z`).getTime() + DAY_MS);
    if (next > day) day = next;
  } else {
    day = new Date(today.getTime() - DAY_MS);
  }
  const client = clientFor(
    config,
    deps,
    connection.instanceId,
    await signingKey(config, connection.publicKey),
  );
  let sent = 0;
  for (; day < today; day = new Date(day.getTime() + DAY_MS)) {
    const report = await buildReport(db, connection.instanceId, day);
    // Stable idempotency key per day, so a retried send is not counted twice.
    await client.report(report, `report-${connection.instanceId}-${dayKey(day)}`).catch((error) => {
      if (error instanceof ProtocolError && error.code === "replayed") return;
      throw error;
    });
    await db
      .update(networkConnection)
      .set({ lastReportDay: dayKey(day) })
      .where(eq(networkConnection.id, 1));
    sent++;
  }
  return { sent };
}

// --- Consent: partner shares email and name ---------------------------------------------------

export const CONSENT_STATE_COOKIE = "br_network_state";
export const CONSENT_CALLBACK_PATH = "/api/network/consent";

/** Where to send the partner's browser to ask for consent; the state goes into a cookie. */
export async function consentRedirect(db: Database, config: NetworkConfig | null) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const state = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  const url = new URL(PATHS.consent, config.networkUrl);
  url.searchParams.set("instance", connection.instanceId);
  url.searchParams.set("state", state);
  url.searchParams.set("returnUrl", new URL(CONSENT_CALLBACK_PATH, config.appUrl).toString());
  return { url: url.toString(), state };
}

let wellKnownCache: { networkUrl: string; key: Key; fetchedAt: number } | undefined;

async function networkPublicKey(config: NetworkConfig, deps: NetworkDeps): Promise<Key> {
  if (deps.fetch) {
    const wellKnown = await fetchWellKnown(config.networkUrl, deps.fetch);
    return importPublicKey(wellKnown.publicKey);
  }
  const now = Date.now();
  if (
    wellKnownCache?.networkUrl === config.networkUrl &&
    now - wellKnownCache.fetchedAt < 60 * 60 * 1000
  ) {
    return wellKnownCache.key;
  }
  const wellKnown = await fetchWellKnown(config.networkUrl);
  const key = await importPublicKey(wellKnown.publicKey);
  wellKnownCache = { networkUrl: config.networkUrl, key, fetchedAt: now };
  return key;
}

/**
 * Verifies the network's signed assertion and turns an approved application into a partner
 * (approved, with the shared email). Returns the email so the partner can sign in.
 */
export async function completeConsent(
  db: Database,
  account: StripeAccount | null,
  config: NetworkConfig | null,
  input: { assertion: string; state: string | undefined },
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const payload = await verifyToken(await networkPublicKey(config, deps), input.assertion);
  const parsed = consentAssertionSchema.safeParse(payload);
  if (!parsed.success) throw new ServiceError("bad_assertion", "The network's answer is invalid");
  const assertion = parsed.data;
  const now = (deps.now ?? (() => new Date()))();
  if (!input.state || !constantTimeEqual(assertion.state, input.state)) {
    throw new ServiceError("bad_state", "This link was started in another browser; try again");
  }
  if (assertion.exp * 1000 < now.getTime()) {
    throw new ServiceError("expired", "The confirmation expired; try again");
  }
  if (assertion.instanceId !== connection.instanceId) {
    throw new ServiceError("bad_assertion", "The confirmation is for another program");
  }

  const [approved] = await db
    .select({ id: networkApplications.id })
    .from(networkApplications)
    .where(
      and(
        eq(networkApplications.profileId, assertion.profileId),
        eq(networkApplications.status, "approved"),
      ),
    )
    .limit(1);
  if (!approved) {
    throw new ServiceError("not_approved", "Your application has not been approved yet");
  }

  const email = assertion.email.toLowerCase();
  const created = await linkApprovedApplications(db, account, {
    profileId: assertion.profileId,
    email,
    name: assertion.displayName,
    now,
  });
  const memberships = await db
    .select({ id: partners.id, programId: partners.programId })
    .from(partners)
    .where(eq(partners.networkProfileId, assertion.profileId))
    .orderBy(asc(partners.createdAt));
  await recordAudit(db, {
    type: "network.partner_linked",
    subjectType: "network_profile",
    subjectId: assertion.profileId,
    data: { consentId: assertion.consentId, partners: memberships.map((row) => row.id) },
  });
  return { email, created, programId: memberships[0]?.programId ?? null };
}

// --- RESTful real-time query (Network -> Instance GET /api/network/v1/partners/:id/summary) --

const QUERY_TOLERANCE_SECONDS = 60;
const LINK_TICKET_TTL_SECONDS = 120;
const SSO_MAX_FUTURE_SECONDS = 120;

/**
 * Verifies an inbound REST request signed by the connected network's Ed25519 key.
 * Rejects unsigned, tampered, stale, wrong-instance, or replayed requests.
 */
export async function verifyNetworkQueryRequest(
  db: Database,
  config: NetworkConfig | null,
  request: Request,
  deps: NetworkDeps = {},
): Promise<{ instanceId: string }> {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") {
    throw new ServiceError("not_connected", "Network connection is off", 404);
  }
  const now = (deps.now ?? (() => new Date()))();
  const instanceId = request.headers.get(HEADERS.instanceId) ?? "";
  const timestamp = Number(request.headers.get(HEADERS.timestamp));
  const signature = request.headers.get(HEADERS.signature) ?? "";
  const idempotencyKey = request.headers.get(HEADERS.idempotencyKey) ?? "";
  if (
    !instanceId ||
    instanceId !== connection.instanceId ||
    !Number.isInteger(timestamp) ||
    !signature ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)
  ) {
    throw new ServiceError("unauthorized", "Missing or invalid signature headers", 401);
  }
  if (Math.abs(now.getTime() / 1000 - timestamp) > QUERY_TOLERANCE_SECONDS) {
    throw new ServiceError("unauthorized", "Request timestamp out of window", 401);
  }
  const url = new URL(request.url);
  const path = `${url.pathname}${url.search}`;
  const valid = await verifyRequest({
    publicKey: await networkPublicKey(config, deps),
    request: { method: request.method, path, timestamp, idempotencyKey, body: "" },
    signature,
    now,
  });
  if (!valid) {
    throw new ServiceError("unauthorized", "Invalid signature", 401);
  }
  const accepted = await db
    .insert(networkNonces)
    .values({ scope: "query", nonce: idempotencyKey })
    .onConflictDoNothing()
    .returning({ nonce: networkNonces.nonce });
  if (accepted.length === 0) {
    throw new ServiceError("replayed", "Idempotency key already used", 401);
  }
  return { instanceId: connection.instanceId };
}

/** Real-time summary for one linked network partner profile. Returns null if not linked here. */
export async function getPartnerSummaryForNetwork(
  db: Database,
  env: { TRACKING_DOMAIN?: string },
  profileId: string,
  now = new Date(),
): Promise<PartnerSummaryResponse | null> {
  const rows = await db
    .select({ partner: partners, program: programs })
    .from(partners)
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(and(eq(partners.networkProfileId, profileId), isNull(partners.leftAt)))
    .orderBy(asc(partners.createdAt));
  if (rows.length === 0) return null;

  const partnerIds = rows.map((row) => row.partner.id);
  const userIds = [
    ...new Set(rows.map((row) => row.partner.userId).filter((id): id is string => Boolean(id))),
  ];
  const recentFrom = new Date(now.getTime() - 30 * DAY_MS);
  const recentUntil = new Date(now.getTime() + 1);
  const paidHistoryFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  const paidHistoryUntil = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const [
    codes,
    promos,
    payeeRows,
    configRows,
    clickRows,
    referralRows,
    processingRows,
    paidHistoryRows,
  ] = await Promise.all([
    db
      .select({
        partnerId: referralCodes.partnerId,
        code: referralCodes.code,
        disabledAt: referralCodes.disabledAt,
      })
      .from(referralCodes)
      .where(inArray(referralCodes.partnerId, partnerIds))
      .orderBy(asc(referralCodes.createdAt)),
    db
      .select({
        partnerId: promotionCodes.partnerId,
        code: promotionCodes.code,
        active: promotionCodes.active,
      })
      .from(promotionCodes)
      .where(inArray(promotionCodes.partnerId, partnerIds))
      .orderBy(asc(promotionCodes.createdAt)),
    userIds.length
      ? db
          .select({ userId: payeeDetails.userId })
          .from(payeeDetails)
          .where(inArray(payeeDetails.userId, userIds))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({
        payoutDay: settings.payoutDay,
        payoutMinimums: settings.payoutMinimums,
        shortLinkTemplate: settings.shortLinkTemplate,
      })
      .from(settings)
      .limit(1),
    db
      .select({
        partnerId: clicks.partnerId,
        clicks30d: sql<number>`(count(*) filter (where ${clicks.createdAt} >= ${recentFrom} and ${clicks.createdAt} < ${recentUntil}))::int`,
        clicksTotal: sql<number>`count(*)::int`,
      })
      .from(clicks)
      .where(
        and(
          inArray(clicks.partnerId, partnerIds),
          eq(clicks.isBot, false),
          ne(clicks.source, "code"),
        ),
      )
      .groupBy(clicks.partnerId),
    db
      .select({
        partnerId: referrals.partnerId,
        customers30d: sql<number>`(count(*) filter (where ${referrals.createdAt} >= ${recentFrom} and ${referrals.createdAt} < ${recentUntil}))::int`,
        customersTotal: sql<number>`count(*)::int`,
      })
      .from(referrals)
      .where(inArray(referrals.partnerId, partnerIds))
      .groupBy(referrals.partnerId),
    db
      .select({
        partnerId: payouts.partnerId,
        currency: payouts.currency,
        amount: sql<number>`coalesce(sum(${payouts.amount}), 0)::int`,
      })
      .from(payouts)
      .where(
        and(
          inArray(payouts.partnerId, partnerIds),
          inArray(payouts.status, ["pending", "submitted"]),
        ),
      )
      .groupBy(payouts.partnerId, payouts.currency),
    db
      .select({
        partnerId: payouts.partnerId,
        month: sql<string>`to_char(${payouts.paidAt} at time zone 'UTC', 'YYYY-MM')`,
        currency: payouts.currency,
        amount: sql<number>`sum(${payouts.amount})::int`,
      })
      .from(payouts)
      .where(
        and(
          inArray(payouts.partnerId, partnerIds),
          eq(payouts.status, "paid"),
          isNotNull(payouts.paidAt),
          gte(payouts.paidAt, paidHistoryFrom),
          lt(payouts.paidAt, paidHistoryUntil),
        ),
      )
      .groupBy(payouts.partnerId, sql`2`, payouts.currency)
      .orderBy(sql`2`, payouts.currency),
  ]);

  const payoutDay = configRows[0]?.payoutDay ?? null;
  const payoutMinimums = configRows[0]?.payoutMinimums ?? {};
  const shortLinkTemplate = configRows[0]?.shortLinkTemplate ?? null;
  const nextPayoutOn = payoutDay ? nextPayoutDate(payoutDay, now).toISOString().slice(0, 10) : null;
  const stats = new Map(
    partnerIds.map((partnerId) => [
      partnerId,
      { clicks30d: 0, customers30d: 0, clicksTotal: 0, customersTotal: 0 },
    ]),
  );
  for (const row of clickRows) {
    const partnerStats = stats.get(row.partnerId);
    if (partnerStats) {
      partnerStats.clicks30d = row.clicks30d;
      partnerStats.clicksTotal = row.clicksTotal;
    }
  }
  for (const row of referralRows) {
    const partnerStats = stats.get(row.partnerId);
    if (partnerStats) {
      partnerStats.customers30d = row.customers30d;
      partnerStats.customersTotal = row.customersTotal;
    }
  }
  const processing = new Map(
    processingRows.map((row) => [`${row.partnerId}:${row.currency}`, row.amount]),
  );
  type MembershipSummary = PartnerSummaryResponse["memberships"][number];
  const paidByMonth = new Map<string, MembershipSummary["paidByMonth"]>();
  for (const row of paidHistoryRows) {
    const history = paidByMonth.get(row.partnerId) ?? [];
    history.push({ month: row.month, currency: row.currency, amount: row.amount });
    paidByMonth.set(row.partnerId, history);
  }

  const memberships: PartnerSummaryResponse["memberships"] = [];
  for (const { partner, program } of rows) {
    const programOpen = isProgramOpen({ status: program.status, endsAt: program.endsAt }, now);
    const activeCode = codes.find((c) => c.partnerId === partner.id && !c.disabledAt)?.code ?? null;
    const activePromo = promos.find((p) => p.partnerId === partner.id && p.active)?.code ?? null;
    let referralUrl: string | null = null;
    let shortUrl: string | null = null;
    if (activeCode && programOpen && partner.status === "approved") {
      const dest = new URL(program.destinationUrl);
      dest.searchParams.set("via", activeCode);
      referralUrl = dest.toString();
      shortUrl = partnerShortLink(
        { template: shortLinkTemplate, trackingDomain: env.TRACKING_DOMAIN },
        activeCode,
      );
    }
    const partnerBalances = await balances(db, partner.id);
    const nextPayout = partnerBalances.map((balance) => {
      const approvedAndProcessing = {
        currency: balance.currency,
        approved: balance.approved,
        processing: processing.get(`${partner.id}:${balance.currency}`) ?? 0,
      };
      const payable = Math.max(
        0,
        approvedAndProcessing.approved - approvedAndProcessing.processing,
      );
      return {
        currency: balance.currency,
        payable,
        minimum: payoutMinimums[balance.currency] ?? 0,
        ready: isPayoutReady([approvedAndProcessing], payoutMinimums),
      };
    });
    memberships.push({
      partnerId: partner.id,
      programId: program.id,
      programName: program.name,
      status: partner.status,
      programOpen,
      referralUrl,
      shortUrl,
      promotionCode: programOpen && partner.status === "approved" ? activePromo : null,
      balances: partnerBalances.map((b) => ({
        currency: b.currency,
        pending: b.pending,
        approved: b.approved,
        paid: b.paid,
      })),
      stats: stats.get(partner.id) ?? {
        clicks30d: 0,
        customers30d: 0,
        clicksTotal: 0,
        customersTotal: 0,
      },
      nextPayout,
      paidByMonth: paidByMonth.get(partner.id) ?? [],
    });
  }

  return {
    profileId,
    hasPayee: payeeRows.length > 0,
    nextPayoutOn,
    memberships,
  };
}

// --- Instance -> Network partner link ticket -------------------------------------------------

/**
 * Signs a short-lived link ticket so an existing signed-in partner on this instance can link
 * their membership to betterrewards.network. The network still verifies the partner's identity
 * on its own side (asymmetric trust: self-hosted instances cannot take over existing accounts).
 */
export async function createPartnerLinkRedirect(
  db: Database,
  config: NetworkConfig | null,
  user: { id: string; email: string; name: string },
  now = new Date(),
): Promise<string> {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  if (!config.matchKey) {
    throw new ServiceError(
      "match_key_missing",
      "Reconnect to betterrewards.network to enable linking",
    );
  }
  const [membership] = await db
    .select({ id: partners.id, name: partners.name })
    .from(partners)
    .where(and(eq(partners.userId, user.id), isNull(partners.leftAt)))
    .limit(1);
  if (!membership)
    throw new ServiceError("no_membership", "No partner profile for this account", 404);

  const keyStr = await signingKey(config, connection.publicKey);
  const key = await importPrivateKey(keyStr);
  const ticket: PartnerLinkTicket = {
    v: 1,
    instanceId: connection.instanceId,
    emailHash: await hashEmailForMatch(config.matchKey, user.email),
    displayName: membership.name || user.name || user.email.split("@")[0] || "Partner",
    exp: Math.floor(now.getTime() / 1000) + LINK_TICKET_TTL_SECONDS,
  };
  const signed = await signToken(key, ticket);
  const url = new URL(PATHS.partnerLink, config.networkUrl);
  url.searchParams.set("instance", connection.instanceId);
  url.searchParams.set("ticket", signed);
  return url.toString();
}

// --- Network -> Instance one-click partner SSO -----------------------------------------------

/**
 * Verifies a single-use network-signed SSO assertion and returns the local partner user id to
 * sign in. Never signs in owners or admins (they must authenticate directly on the instance).
 */
export async function completePartnerSso(
  db: Database,
  config: NetworkConfig | null,
  input: { assertion: string },
  deps: NetworkDeps = {},
): Promise<{
  userId: string;
  programId: string | null;
  target?: PartnerSsoAssertion["target"];
}> {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const payload = await verifyToken(await networkPublicKey(config, deps), input.assertion);
  let parsed = partnerSsoAssertionSchema.safeParse(payload);
  if (!parsed.success && typeof payload === "object" && payload !== null && "target" in payload) {
    // A newer network may add a navigation target. Ignore only that field; every identity and
    // protocol field is still checked strictly on the second pass.
    const { target: _target, ...withoutTarget } = payload;
    parsed = partnerSsoAssertionSchema.safeParse(withoutTarget);
  }
  if (!parsed.success) {
    throw new ServiceError("bad_assertion", "Invalid SSO assertion", 400);
  }
  const assertion = parsed.data;
  const now = (deps.now ?? (() => new Date()))();
  const nowSec = Math.floor(now.getTime() / 1000);
  if (assertion.exp < nowSec || assertion.exp > nowSec + SSO_MAX_FUTURE_SECONDS) {
    throw new ServiceError("expired", "SSO link expired; open the portal again", 400);
  }
  if (assertion.instanceId !== connection.instanceId) {
    throw new ServiceError("bad_assertion", "SSO link is for another instance", 400);
  }

  const consumed = await db
    .insert(networkNonces)
    .values({ scope: "sso", nonce: assertion.jti })
    .onConflictDoNothing()
    .returning({ nonce: networkNonces.nonce });
  if (consumed.length === 0) {
    throw new ServiceError("replayed", "SSO link was already used", 409);
  }

  const email = assertion.email.trim().toLowerCase();
  const linked = await db
    .select({
      id: partners.id,
      programId: partners.programId,
      name: partners.name,
      userId: partners.userId,
    })
    .from(partners)
    .where(
      and(
        eq(partners.networkProfileId, assertion.profileId),
        sql`lower(${partners.email}) = ${email}`,
        isNull(partners.leftAt),
      ),
    )
    .orderBy(asc(partners.createdAt));
  if (linked.length === 0) {
    throw new ServiceError("not_linked", "Partner is not linked to this instance", 403);
  }

  // Hard security rule: owner/admin accounts can NEVER be signed in via network SSO.
  const [existingUser] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (existingUser && existingUser.role !== "partner") {
    throw new ServiceError("staff_sso_forbidden", "Staff accounts must sign in directly", 403);
  }

  let userId = existingUser?.id;
  if (!userId) {
    userId = createId("usr");
    await db.insert(users).values({
      id: userId,
      email,
      name: linked[0]?.name ?? email.split("@")[0] ?? "Partner",
      emailVerified: true,
      role: "partner",
    });
  }
  await db
    .update(partners)
    .set({ userId })
    .where(and(isNull(partners.userId), sql`lower(${partners.email}) = ${email}`));

  await recordAudit(db, {
    type: "network.partner_sso",
    actorUserId: userId,
    subjectType: "network_profile",
    subjectId: assertion.profileId,
  });

  const programId =
    assertion.programId && linked.some((row) => row.programId === assertion.programId)
      ? assertion.programId
      : (linked[0]?.programId ?? null);
  return { userId, programId, ...(assertion.target ? { target: assertion.target } : {}) };
}

/** Drops network nonce rows older than 24 hours (called by maintenance job). */
export async function pruneNetworkNonces(db: Database, now = new Date()): Promise<void> {
  await db
    .delete(networkNonces)
    .where(lt(networkNonces.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)));
}
