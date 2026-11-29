import {
  type AppleAppStoreClient,
  AppleAppStoreApiError,
  AppleJwsVerificationError,
  type AppleDecodedTransaction,
  type ApplePromotionalOfferSignature,
  appAccountTokenToClickId,
  appleCustomerKey,
  appleMilliunitsToMinor,
  applePaymentKey,
  classifyAppleNotification,
  classifyAppleTransaction,
  clickIdToAppAccountToken,
  createAppleAppStoreClient,
  signApplePromotionalOffer,
  type VerifiedAppleNotification,
  verifyAppleNotificationV2,
  verifyAppleTransactionJws,
} from "@betterrewards/apple-iap";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { constantTimeEqual } from "../crypto";
import type { Database } from "../db/index";
import {
  billingProviderEvents,
  clicks,
  mobileAttributionTokens,
  partners as partnerTable,
  programs,
} from "../db/schema/index";
import type { JobSender } from "../queue";
import {
  type AppleIapEnv,
  type AppleIapResolvedConfig,
  readAppleIapConfig,
  touchAppleLastSyncedAt,
} from "./apple-config";
import {
  type CanonicalBillingEvent,
  type CanonicalOutcome,
  recordAndApplyCanonicalEvent,
} from "./canonical";

const INITIAL_HISTORY_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const OVERLAP_WINDOW_MS = 10 * 60 * 1000;
const SANDBOX_MAX_LOOKBACK_MS = 29 * 24 * 60 * 60 * 1000;
const PRODUCTION_MAX_LOOKBACK_MS = 179 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_PAGES = 25;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Persists a mapping from an app-managed mobile account identifier (StoreKit 2 UUID or Google Play
 * obfuscatedExternalAccountId) to a tracked BetterRewards click.
 */
export async function bindMobileAttributionToken(
  db: Database,
  input: {
    platform: "ios" | "android";
    externalAccountId: string;
    clickId: string;
  },
): Promise<{ ok: true } | { ok: false; reason: "unknown_click" }> {
  const [click] = await db
    .select({ id: clicks.id })
    .from(clicks)
    .where(eq(clicks.id, input.clickId));
  if (!click) return { ok: false, reason: "unknown_click" };

  const normalizedId =
    input.platform === "ios"
      ? input.externalAccountId.trim().toLowerCase()
      : input.externalAccountId.trim();

  await db
    .insert(mobileAttributionTokens)
    .values({
      platform: input.platform,
      externalAccountId: normalizedId,
      clickId: click.id,
    })
    .onConflictDoUpdate({
      target: [mobileAttributionTokens.platform, mobileAttributionTokens.externalAccountId],
      set: {
        clickId: click.id,
        updatedAt: new Date(),
      },
    });
  return { ok: true };
}

/**
 * Zero-trust inline binding during `POST /api/track/conversion` when the app's StoreKit 2
 * `appAccountToken` or Google Play `obfuscatedAccountId` is occupied by its own `userId`.
 *
 * Accepts a client-supplied `attributionId` ONLY when:
 * 1. `verifiedExternalAccountId` (from Apple's signed JWS or Google Play API) is non-empty and
 *    matches `claimedExternalAccountId` in constant time (proves the caller owns the purchase).
 * 2. `attributionId` exists in `clicks` and was created at or before `purchasedAt` (+5s skew)
 *    to prevent post-purchase retro-attribution.
 * 3. Persists `(platform, verifiedExternalAccountId) -> attributionId` (`onConflictDoNothing`)
 *    so subsequent renewals and 12h reconciliation resolve automatically without re-sending.
 */
export async function verifyAndBindConversionAttribution(
  db: Database,
  input: {
    platform: "ios" | "android";
    verifiedExternalAccountId: string | undefined;
    claimedExternalAccountId: string | undefined;
    attributionId: string | undefined;
    purchasedAt: Date;
  },
): Promise<string | null> {
  const verified = input.verifiedExternalAccountId?.trim();
  const claimed = input.claimedExternalAccountId?.trim();
  const attributionId = input.attributionId?.trim();
  if (!verified || !claimed || !attributionId) return null;

  const normVerified = input.platform === "ios" ? verified.toLowerCase() : verified;
  const normClaimed = input.platform === "ios" ? claimed.toLowerCase() : claimed;
  if (!constantTimeEqual(normVerified, normClaimed)) return null;

  const [click] = await db
    .select({ id: clicks.id, createdAt: clicks.createdAt })
    .from(clicks)
    .where(eq(clicks.id, attributionId));
  if (!click) return null;
  if (click.createdAt.getTime() > input.purchasedAt.getTime() + 5_000) return null;

  await db
    .insert(mobileAttributionTokens)
    .values({
      platform: input.platform,
      externalAccountId: normVerified,
      clickId: click.id,
    })
    .onConflictDoNothing({
      target: [mobileAttributionTokens.platform, mobileAttributionTokens.externalAccountId],
    });
  return click.id;
}

async function resolveAppleAttribution(
  db: Database,
  transaction: AppleDecodedTransaction,
  claim?: { attributionId?: string; externalAccountId?: string; purchasedAt: Date },
): Promise<{ clickId: string | null; promotionCodePartnerId: string | null }> {
  let clickId: string | null = null;
  let derivedClickId: string | null = null;
  if (transaction.appAccountToken) {
    const normalized = transaction.appAccountToken.trim().toLowerCase();
    const [bound] = await db
      .select({ clickId: mobileAttributionTokens.clickId })
      .from(mobileAttributionTokens)
      .where(
        and(
          eq(mobileAttributionTokens.platform, "ios"),
          eq(mobileAttributionTokens.externalAccountId, normalized),
        ),
      );
    if (bound?.clickId) {
      clickId = bound.clickId;
    } else {
      derivedClickId = appAccountTokenToClickId(normalized);
      if (derivedClickId) {
        // Every StoreKit 2 UUID converts syntactically to a clk_... string, so verify a real click
        // exists before treating appAccountToken as a direct click UUID (otherwise an app's own
        // user UUID would shadow inline externalAccountId binding or VIP offerIdentifier fallback).
        const [directClick] = await db
          .select({ id: clicks.id })
          .from(clicks)
          .where(eq(clicks.id, derivedClickId));
        if (directClick) clickId = directClick.id;
      }
    }
  }

  if (!clickId && claim) {
    clickId = await verifyAndBindConversionAttribution(db, {
      platform: "ios",
      verifiedExternalAccountId: transaction.appAccountToken,
      claimedExternalAccountId: claim.externalAccountId,
      attributionId: claim.attributionId,
      purchasedAt: claim.purchasedAt,
    });
  }

  // Fallback for VIP external App Store Offer Code links (no matching click): match partner.appleOfferId.
  let promotionCodePartnerId: string | null = null;
  const offerIdentifier = transaction.offerIdentifier?.trim();
  if (offerIdentifier && !clickId) {
    const [offerPartner] = await db
      .select({ id: partnerTable.id })
      .from(partnerTable)
      .where(eq(partnerTable.appleOfferId, offerIdentifier));
    promotionCodePartnerId = offerPartner?.id ?? null;
  }

  // Preserve derivedClickId as a final fallback so synthetic install-check UUIDs still resolve.
  if (!clickId && !promotionCodePartnerId && derivedClickId) {
    clickId = derivedClickId;
  }

  return { clickId, promotionCodePartnerId };
}

function createConfiguredAppleClient(
  cfg: AppleIapResolvedConfig,
  override?: AppleAppStoreClient,
  fetchImpl?: typeof fetch,
): AppleAppStoreClient | null {
  if (override) return override;
  if (!cfg.bundleId || !cfg.keyId || !cfg.issuerId || !cfg.privateKeyPem) return null;
  return createAppleAppStoreClient({
    bundleId: cfg.bundleId,
    keyId: cfg.keyId,
    issuerId: cfg.issuerId,
    privateKeyPem: cfg.privateKeyPem,
    environment: cfg.environment,
    fetch: fetchImpl,
  });
}

function transactionEventType(transaction: AppleDecodedTransaction): string {
  if (typeof transaction.revocationDate === "number") return "REFUND";
  if (transaction.type === "Auto-Renewable Subscription") {
    return transaction.transactionReason === "RENEWAL" ? "DID_RENEW" : "SUBSCRIBED";
  }
  return "ONE_TIME_CHARGE";
}

function appleTransactionMoney(transaction: AppleDecodedTransaction): {
  amountMinor: number;
  currency: string;
} {
  const currency = transaction.currency?.trim().toLowerCase() ?? "";
  const rawPrice = transaction.price ?? 0;
  if (rawPrice <= 0 || !currency) return { amountMinor: 0, currency };
  return { amountMinor: appleMilliunitsToMinor(rawPrice, currency), currency };
}

async function translateAppleNotification(input: {
  db: Database;
  eventId: string;
  environment: string;
  verified: VerifiedAppleNotification;
  now: Date;
}): Promise<CanonicalBillingEvent> {
  const { notification, transaction, renewalInfo } = input.verified;
  const action = classifyAppleNotification(notification.notificationType);
  const occurredAt = transaction?.purchaseDate
    ? new Date(transaction.purchaseDate)
    : notification.signedDate
      ? new Date(notification.signedDate)
      : input.now;
  const transactionId = transaction?.transactionId ?? null;
  const originalTransactionId =
    transaction?.originalTransactionId ?? renewalInfo?.originalTransactionId ?? null;

  if (action === "test") {
    return {
      kind: "test",
      provider: "apple_iap",
      eventId: input.eventId,
      eventType: notification.notificationType,
      environment: input.environment,
      extraOutcome: {
        notificationUUID: notification.notificationUUID,
        environment: input.verified.environment,
        bundleId: input.verified.bundleId,
      },
    };
  }

  if (action === "earning") {
    if (!transaction) {
      return {
        kind: "ignored",
        provider: "apple_iap",
        eventId: input.eventId,
        eventType: notification.notificationType,
        environment: input.environment,
        reason: "missing_transaction",
      };
    }
    if (transaction.inAppOwnershipType === "FAMILY_SHARED") {
      return {
        kind: "ignored",
        provider: "apple_iap",
        eventId: input.eventId,
        eventType: notification.notificationType,
        environment: input.environment,
        transactionId,
        originalTransactionId,
        reason: "family_shared",
      };
    }
    const attribution = await resolveAppleAttribution(input.db, transaction);
    const { amountMinor, currency } = appleTransactionMoney(transaction);
    const customerKey = appleCustomerKey(transaction.originalTransactionId);
    return {
      kind: "transaction.succeeded",
      provider: "apple_iap",
      eventId: input.eventId,
      eventType: notification.notificationType,
      environment: input.environment,
      transactionId: transaction.transactionId,
      originalTransactionId: transaction.originalTransactionId,
      customerKey,
      candidateCustomerKeys: [customerKey],
      paymentKey: applePaymentKey(transaction.transactionId),
      productId: transaction.productId,
      amountMinor,
      currency,
      occurredAt,
      isOneTime: notification.notificationType === "ONE_TIME_CHARGE",
      subscriptionExpiresAt: transaction.expiresDate ? new Date(transaction.expiresDate) : null,
      attribution,
    };
  }

  if (action === "reversal") {
    if (!transaction) {
      return {
        kind: "ignored",
        provider: "apple_iap",
        eventId: input.eventId,
        eventType: notification.notificationType,
        environment: input.environment,
        reason: "missing_transaction",
      };
    }
    return {
      kind: "transaction.refunded",
      provider: "apple_iap",
      eventId: input.eventId,
      eventType: notification.notificationType,
      environment: input.environment,
      transactionId,
      originalTransactionId,
      paymentKey: applePaymentKey(transaction.transactionId),
      reason: notification.notificationType === "REVOKE" ? "apple_revoke" : "apple_refund",
    };
  }

  if (action === "subscription_ended") {
    if (!originalTransactionId) {
      return {
        kind: "ignored",
        provider: "apple_iap",
        eventId: input.eventId,
        eventType: notification.notificationType,
        environment: input.environment,
        reason: "missing_original_transaction",
      };
    }
    return {
      kind: "subscription.expired",
      provider: "apple_iap",
      eventId: input.eventId,
      eventType: notification.notificationType,
      environment: input.environment,
      transactionId,
      originalTransactionId,
      candidateCustomerKeys: [appleCustomerKey(originalTransactionId)],
      endedAt: occurredAt,
    };
  }

  return {
    kind: "ignored",
    provider: "apple_iap",
    eventId: input.eventId,
    eventType: notification.notificationType,
    environment: input.environment,
    transactionId,
    originalTransactionId,
    extraOutcome: { notificationType: notification.notificationType },
  };
}

export type ReportAppleConversionResult =
  | {
      ok: true;
      duplicate: boolean;
      type: string;
      transactionId: string;
      outcome: CanonicalOutcome;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };

/**
 * Primary Apple App Store IAP ingestion path (`POST /api/track/conversion` with `platform: "ios"`).
 *
 * Fetches the Apple-signed `signedTransactionInfo` JWS directly from Apple's `Get Transaction Info`
 * API, verifies the Apple Root CA `x5c` certificate chain, optionally verifies and binds an inline
 * `attributionId + externalAccountId` pair when `appAccountToken` holds the app's own user UUID,
 * translates into a `CanonicalBillingEvent`, and projects into L5/L6 via `recordAndApplyCanonicalEvent`.
 */
export async function reportAppleConversion(input: {
  transactionId: string;
  attributionId?: string;
  externalAccountId?: string;
  db: Database;
  env: AppleIapEnv;
  jobs: JobSender;
  now?: () => Date;
  client?: AppleAppStoreClient;
  fetch?: typeof fetch;
  /** Test-only override for Apple Root CA SHA-256 fingerprints. */
  trustedRootFingerprints?: readonly string[];
  skipDateCheck?: boolean;
}): Promise<ReportAppleConversionResult> {
  const cfg = await readAppleIapConfig(input.db, input.env);
  const client = createConfiguredAppleClient(cfg, input.client, input.fetch);
  if (!cfg.enabled || !cfg.bundleId || !client) {
    return {
      ok: false,
      status: 503,
      code: "not_configured",
      message: "Apple App Store IAP is not configured",
    };
  }

  let signedTransactionInfo: string;
  try {
    const response = await client.getTransactionInfo(input.transactionId);
    signedTransactionInfo = response.signedTransactionInfo;
  } catch (error) {
    if (error instanceof AppleAppStoreApiError) {
      if (error.status === 404 || error.errorCode === 4040010 || error.errorCode === 4000006) {
        return {
          ok: false,
          status: 404,
          code: "transaction_not_found",
          message: "Apple transaction was not found in the configured environment",
        };
      }
      return {
        ok: false,
        status: 502,
        code: "apple_api_error",
        message: error.errorMessage ?? `Apple App Store API error (HTTP ${error.status})`,
      };
    }
    throw error;
  }

  const now = (input.now ?? (() => new Date()))();
  let transaction: AppleDecodedTransaction;
  try {
    transaction = verifyAppleTransactionJws(signedTransactionInfo, {
      trustedRootFingerprints: input.trustedRootFingerprints,
      now,
      skipDateCheck: input.skipDateCheck,
    });
  } catch (error) {
    if (error instanceof AppleJwsVerificationError) {
      return { ok: false, status: 400, code: error.code, message: error.message };
    }
    return {
      ok: false,
      status: 400,
      code: "invalid_signature",
      message: "Apple transaction JWS verification failed",
    };
  }

  if (transaction.bundleId !== cfg.bundleId) {
    return {
      ok: false,
      status: 400,
      code: "bundle_id_mismatch",
      message: `Transaction bundleId ${transaction.bundleId} does not match configured ${cfg.bundleId}`,
    };
  }
  if (transaction.environment && transaction.environment !== cfg.environment) {
    return {
      ok: false,
      status: 400,
      code: "environment_mismatch",
      message: `Transaction environment ${transaction.environment} does not match configured ${cfg.environment}`,
    };
  }

  const action = classifyAppleTransaction(transaction);
  const eventType = transactionEventType(transaction);
  const environment = transaction.environment ?? cfg.environment;
  const eventId =
    action === "reversal"
      ? `apple:tx-rev:${transaction.transactionId}`
      : `apple:tx:${transaction.transactionId}`;

  let canonical: CanonicalBillingEvent;
  if (action === "ignore") {
    canonical = {
      kind: "ignored",
      provider: "apple_iap",
      eventId,
      eventType,
      environment,
      transactionId: transaction.transactionId,
      originalTransactionId: transaction.originalTransactionId,
      reason: "family_shared",
    };
  } else if (action === "reversal") {
    canonical = {
      kind: "transaction.refunded",
      provider: "apple_iap",
      eventId,
      eventType,
      environment,
      transactionId: transaction.transactionId,
      originalTransactionId: transaction.originalTransactionId,
      paymentKey: applePaymentKey(transaction.transactionId),
      reason: "apple_refund",
    };
  } else {
    const purchasedAt = transaction.purchaseDate ? new Date(transaction.purchaseDate) : now;
    const attribution = await resolveAppleAttribution(input.db, transaction, {
      attributionId: input.attributionId,
      externalAccountId: input.externalAccountId,
      purchasedAt,
    });
    const { amountMinor, currency } = appleTransactionMoney(transaction);
    const customerKey = appleCustomerKey(transaction.originalTransactionId);
    canonical = {
      kind: "transaction.succeeded",
      provider: "apple_iap",
      eventId,
      eventType,
      environment,
      transactionId: transaction.transactionId,
      originalTransactionId: transaction.originalTransactionId,
      customerKey,
      candidateCustomerKeys: [customerKey],
      paymentKey: applePaymentKey(transaction.transactionId),
      productId: transaction.productId,
      amountMinor,
      currency,
      occurredAt: transaction.purchaseDate ? new Date(transaction.purchaseDate) : now,
      isOneTime: eventType === "ONE_TIME_CHARGE",
      subscriptionExpiresAt: transaction.expiresDate ? new Date(transaction.expiresDate) : null,
      attribution,
    };
  }

  const { duplicate, outcome } = await recordAndApplyCanonicalEvent({
    db: input.db,
    jobs: input.jobs,
    authSecret: input.env.AUTH_SECRET,
    event: canonical,
    now,
  });

  return {
    ok: true,
    duplicate,
    type: eventType,
    transactionId: transaction.transactionId,
    outcome,
  };
}

export type SyncAppleHistoryResult = {
  skipped: boolean;
  reason?: string;
  fetched: number;
  processed: number;
  duplicates: number;
  failed: number;
  syncedAt: string | null;
};

/**
 * Low-frequency reconciliation job (default every 12h + manual Admin trigger) that pulls
 * historical App Store Server Notifications V2 via `POST /inApps/v1/notifications/history`.
 */
export async function syncAppleNotificationHistory(input: {
  db: Database;
  env: AppleIapEnv;
  jobs: JobSender;
  now?: () => Date;
  client?: AppleAppStoreClient;
  fetch?: typeof fetch;
  /** Override start timestamp (ms); defaults to `lastSyncedAt - 10m` or 24h lookback on first run. */
  startDateMs?: number;
  /** Test-only override for Apple Root CA SHA-256 fingerprints. */
  trustedRootFingerprints?: readonly string[];
  skipDateCheck?: boolean;
}): Promise<SyncAppleHistoryResult> {
  const cfg = await readAppleIapConfig(input.db, input.env);
  const client = createConfiguredAppleClient(cfg, input.client, input.fetch);
  if (!cfg.enabled || !cfg.bundleId || !client) {
    return {
      skipped: true,
      reason: "not_configured",
      fetched: 0,
      processed: 0,
      duplicates: 0,
      failed: 0,
      syncedAt: cfg.lastSyncedAt,
    };
  }

  const now = (input.now ?? (() => new Date()))();
  const endDate = now.getTime();
  const maxLookback =
    cfg.environment === "Production" ? PRODUCTION_MAX_LOOKBACK_MS : SANDBOX_MAX_LOOKBACK_MS;
  const earliestAllowed = endDate - maxLookback;

  const parsedLastSync = cfg.lastSyncedAt ? Date.parse(cfg.lastSyncedAt) : Number.NaN;
  const rawStart =
    input.startDateMs ??
    (Number.isFinite(parsedLastSync)
      ? parsedLastSync - OVERLAP_WINDOW_MS
      : endDate - INITIAL_HISTORY_LOOKBACK_MS);
  const startDate = Math.max(earliestAllowed, Math.min(rawStart, endDate - 1000));

  let paginationToken: string | undefined;
  let fetched = 0;
  let processed = 0;
  let duplicates = 0;
  let failed = 0;

  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    const res = await client.getNotificationHistory({
      startDate,
      endDate,
      paginationToken,
    });
    for (const item of res.notificationHistory) {
      fetched += 1;
      try {
        const verified = verifyAppleNotificationV2(item.signedPayload, {
          expectedBundleId: cfg.bundleId,
          expectedEnvironment: cfg.environment,
          trustedRootFingerprints: input.trustedRootFingerprints,
          now,
          skipDateCheck: input.skipDateCheck,
        });
        const canonical = await translateAppleNotification({
          db: input.db,
          eventId: `apple:${verified.notification.notificationUUID}`,
          environment: verified.environment ?? cfg.environment,
          verified,
          now,
        });
        const result = await recordAndApplyCanonicalEvent({
          db: input.db,
          jobs: input.jobs,
          authSecret: input.env.AUTH_SECRET,
          event: canonical,
          now,
        });
        if (result.duplicate) duplicates += 1;
        else processed += 1;
      } catch (error) {
        failed += 1;
        console.error("[apple-iap] failed to process historical notification", error);
      }
    }
    if (!res.hasMore || !res.paginationToken) break;
    paginationToken = res.paginationToken;
  }

  await touchAppleLastSyncedAt(input.db, now);
  return {
    skipped: false,
    fetched,
    processed,
    duplicates,
    failed,
    syncedAt: now.toISOString(),
  };
}

export type BillingEventSummary = {
  id: string;
  provider: string;
  eventType: string;
  environment: string;
  transactionId: string | null;
  status: string;
  result: string | null;
  reason: string | null;
  error: string | null;
  receivedAt: Date;
};

export async function listBillingProviderEvents(
  db: Database,
  provider: "apple_iap" | "google_play" | "revenuecat",
  limit = 50,
): Promise<BillingEventSummary[]> {
  const rows = await db
    .select()
    .from(billingProviderEvents)
    .where(eq(billingProviderEvents.provider, provider))
    .orderBy(desc(billingProviderEvents.receivedAt))
    .limit(limit);
  return rows.map((row) => {
    const outcome = isRecord(row.outcome) ? row.outcome : null;
    return {
      id: row.id,
      provider: row.provider,
      eventType: row.eventType,
      environment: row.environment,
      transactionId: row.transactionId,
      status: row.status,
      result: typeof outcome?.result === "string" ? outcome.result : null,
      reason: typeof outcome?.reason === "string" ? outcome.reason : null,
      error: row.error,
      receivedAt: row.receivedAt,
    };
  });
}

export type SignAppleOfferResult =
  | { ok: true; signature: ApplePromotionalOfferSignature }
  | {
      ok: false;
      status: number;
      code: "not_configured" | "unknown_click" | "offer_not_configured" | "offer_mismatch";
      message: string;
    };

/**
 * Signs an Apple StoreKit 2 Promotional Offer for an active tracked click using the instance's
 * configured In-App Purchase `.p8` key.
 */
export async function signAppleOfferForClick(
  db: Database,
  env: AppleIapEnv,
  input: {
    clickId: string;
    productId: string;
    offerId?: string;
    now?: Date;
  },
): Promise<SignAppleOfferResult> {
  const cfg = await readAppleIapConfig(db, env);
  if (!cfg.enabled || !cfg.bundleId || !cfg.keyId || !cfg.privateKeyPem) {
    return {
      ok: false,
      status: 503,
      code: "not_configured",
      message: "Apple App Store IAP signing key is not configured",
    };
  }

  const now = input.now ?? new Date();
  const [row] = await db
    .select({
      clickId: clicks.id,
      programOfferId: programs.appleOfferId,
      partnerOfferId: partnerTable.appleOfferId,
    })
    .from(clicks)
    .innerJoin(partnerTable, eq(partnerTable.id, clicks.partnerId))
    .innerJoin(programs, eq(programs.id, partnerTable.programId))
    .where(
      and(
        eq(clicks.id, input.clickId),
        eq(partnerTable.status, "approved"),
        eq(programs.status, "active"),
        or(isNull(programs.endsAt), gt(programs.endsAt, now)),
      ),
    )
    .limit(1);

  if (!row) {
    return {
      ok: false,
      status: 404,
      code: "unknown_click",
      message: "No active referral click found",
    };
  }

  const allowedOfferIds = [row.partnerOfferId, row.programOfferId].filter((id): id is string =>
    Boolean(id && id.trim().length > 0),
  );
  const resolvedOfferId = input.offerId?.trim() || allowedOfferIds[0] || null;
  if (!resolvedOfferId) {
    return {
      ok: false,
      status: 404,
      code: "offer_not_configured",
      message: "This program does not have an Apple Offer ID configured",
    };
  }
  if (!allowedOfferIds.includes(resolvedOfferId)) {
    return {
      ok: false,
      status: 403,
      code: "offer_mismatch",
      message: "Requested offerId is not allowed for this referral program",
    };
  }

  const appAccountToken = clickIdToAppAccountToken(row.clickId);
  const signature = signApplePromotionalOffer({
    bundleId: cfg.bundleId,
    keyId: cfg.keyId,
    privateKeyPem: cfg.privateKeyPem,
    productId: input.productId,
    offerId: resolvedOfferId,
    appAccountToken: appAccountToken ?? "",
    timestamp: now.getTime(),
  });
  return { ok: true, signature };
}
