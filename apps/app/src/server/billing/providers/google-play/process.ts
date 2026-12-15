import {
  classifyGooglePlayOneTimeNotification,
  classifyGooglePlaySubscriptionNotification,
  createGooglePlayClient,
  GooglePlayApiError,
  type GooglePlayClient,
  type GooglePlayMoney,
  type GooglePlaySubscriptionV2,
  googlePlayCustomerKey,
  googlePlayMoneyToMinor,
  googlePlayPaymentKey,
  GooglePlayRtdnError,
  type ParsedGooglePlayRtdn,
  parseGooglePlayPubSubEnvelope,
  verifyGooglePlayWebhookToken,
} from "@betterrewards/google-play";
import { isClickId } from "@betterrewards/sdk";
import { and, asc, eq, like, lte } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { commissionEntries, mobileAttributionTokens, referrals } from "../../../db/schema/index";
import { BodyTooLargeError, errorResponse, json, readBodyText } from "../../../http";
import type { JobSender } from "../../../queue";
import { installCheckClickFor, verifyAndBindConversionAttribution } from "../../mobile-attribution";
import {
  type CanonicalBillingEvent,
  type CanonicalOutcome,
  recordAndApplyCanonicalEvent,
} from "../../canonical";
import {
  type GooglePlayEnv,
  type GooglePlayResolvedConfig,
  readGooglePlayConfig,
  touchGooglePlayLastSyncedAt,
} from "./config";

const MAX_GOOGLE_PLAY_WEBHOOK_BYTES = 1024 * 1024;
/** Google keeps voided purchases for 30 days; each run reads all but a margin of them. */
const VOIDED_MAX_LOOKBACK_MS = 29 * 24 * 60 * 60 * 1000;
/** Google Play purchaseTokens become invalid 60 days after subscription expiry. */
const TOKEN_EXPIRED_CUTOFF_MS = 60 * 24 * 60 * 60 * 1000;
const RENEWAL_CHECK_BUFFER_MS = 15 * 60 * 1000;
const MAX_VOIDED_PAGES = 20;
const MAX_SUBSCRIPTIONS_PER_SYNC = 100;
const MAX_ORDERS_PER_SYNC = 500;

function createConfiguredGooglePlayClient(
  cfg: GooglePlayResolvedConfig,
  override?: GooglePlayClient,
  now?: () => Date,
): GooglePlayClient | null {
  if (override) return override;
  if (!cfg.packageName || !cfg.serviceAccount) return null;
  return createGooglePlayClient({
    packageName: cfg.packageName,
    serviceAccount: cfg.serviceAccount,
    now,
  });
}

async function resolveClickIdForAndroidAccount(
  db: Database,
  obfuscatedAccountId: string | undefined,
  claim?: { attributionId?: string; externalAccountId?: string; purchasedAt: Date },
): Promise<{ clickId: string | null; boundAt?: Date }> {
  if (obfuscatedAccountId) {
    const trimmed = obfuscatedAccountId.trim();
    const [bound] = await db
      .select({
        clickId: mobileAttributionTokens.clickId,
        boundAt: mobileAttributionTokens.updatedAt,
      })
      .from(mobileAttributionTokens)
      .where(
        and(
          eq(mobileAttributionTokens.platform, "android"),
          eq(mobileAttributionTokens.externalAccountId, trimmed),
        ),
      );
    if (bound?.clickId) return { clickId: bound.clickId, boundAt: bound.boundAt };
    if (isClickId(trimmed)) return { clickId: trimmed };
    // The owner's test device, bound to the install check's code.
    const installCheck = await installCheckClickFor(db, "android", [trimmed]);
    if (installCheck) return { clickId: installCheck.clickId };
  }
  if (claim) {
    const clickId = await verifyAndBindConversionAttribution(db, {
      platform: "android",
      verifiedExternalAccountId: obfuscatedAccountId,
      claimedExternalAccountId: claim.externalAccountId,
      attributionId: claim.attributionId,
      purchasedAt: claim.purchasedAt,
    });
    return { clickId };
  }
  return { clickId: null };
}

function parseExpiryDate(expiryTime: string | undefined): Date | null {
  if (!expiryTime) return null;
  const ms = Date.parse(expiryTime);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function computeNextSyncAt(sub: GooglePlaySubscriptionV2, now: Date): Date | null {
  if (
    sub.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED" ||
    sub.subscriptionState === "SUBSCRIPTION_STATE_REVOKED"
  ) {
    return null;
  }
  const expiry = parseExpiryDate(sub.lineItems[0]?.expiryTime);
  if (!expiry) return new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const nowMs = now.getTime();
  const expiryMs = expiry.getTime();
  // Stop polling once past Google Play's 60-day token retention window.
  if (nowMs - expiryMs >= TOKEN_EXPIRED_CUTOFF_MS) return null;

  if (expiryMs > nowMs) {
    return new Date(expiryMs + RENEWAL_CHECK_BUFFER_MS);
  }
  // Grace period / account hold backoff: 1d -> 3d -> 7d after expiry.
  const pastMs = nowMs - expiryMs;
  if (pastMs < 24 * 60 * 60 * 1000) return new Date(nowMs + 24 * 60 * 60 * 1000);
  if (pastMs < 7 * 24 * 60 * 60 * 1000) return new Date(nowMs + 3 * 24 * 60 * 60 * 1000);
  return new Date(nowMs + 7 * 24 * 60 * 60 * 1000);
}

/**
 * Resolves the exact buyer-paid amount for a Google Play order via `orders.get` (so $0 free trials
 * lock referrals without earning and intro/promo discounts book exact paid totals), with the tax
 * it includes, which commissions leave out. Falls back to `fallbackMoney` (e.g. `recurringPrice`,
 * with no tax known) only when `orders.get` is unavailable or returns 404. Permission errors (403)
 * propagate rather than guessing `recurringPrice` on a potential $0 trial.
 */
async function resolveExactPaidMoney(
  client: GooglePlayClient,
  orderId: string,
  fallbackMoney?: GooglePlayMoney,
): Promise<{ amountMinor: number; taxMinor: number; currency: string }> {
  if (client.getOrder) {
    try {
      const order = await client.getOrder(orderId);
      const line = order.lineItems[0];
      const money = order.total ?? line?.total;
      if (money) {
        const tax = order.total ? order.tax : line?.tax;
        return {
          amountMinor: googlePlayMoneyToMinor(money),
          taxMinor: tax ? googlePlayMoneyToMinor(tax) : 0,
          currency: money.currencyCode.trim().toLowerCase(),
        };
      }
    } catch (error) {
      // Fall back only when Orders API is unavailable (404 on test/older order ids).
      if (!(error instanceof GooglePlayApiError && error.status === 404)) {
        throw error;
      }
    }
  }
  if (!fallbackMoney) return { amountMinor: 0, taxMinor: 0, currency: "" };
  return {
    amountMinor: googlePlayMoneyToMinor(fallbackMoney),
    taxMinor: 0,
    currency: fallbackMoney.currencyCode.trim().toLowerCase(),
  };
}

async function translateSubscriptionSnapshot(input: {
  db: Database;
  client: GooglePlayClient;
  eventId: string;
  eventType: string;
  mode: "sandbox" | "live";
  environment: string;
  purchaseToken: string;
  sub: GooglePlaySubscriptionV2;
  fallbackProductId?: string;
  occurredAt: Date;
  now: Date;
  claim?: { attributionId?: string; externalAccountId?: string };
}): Promise<CanonicalBillingEvent> {
  const { sub, purchaseToken, eventId, eventType, environment } = input;
  if (input.mode === "live" && sub.isTestPurchase) {
    return {
      kind: "ignored",
      provider: "google_play",
      eventId,
      eventType,
      environment,
      transactionId: sub.latestOrderId,
      originalTransactionId: purchaseToken,
      reason: "test_purchase_in_live_mode",
    };
  }

  const primaryKey = googlePlayCustomerKey(purchaseToken);
  const candidateKeys = sub.linkedPurchaseToken
    ? [primaryKey, googlePlayCustomerKey(sub.linkedPurchaseToken)]
    : [primaryKey];

  // A revoked subscription has ended; which order was refunded is told by the order itself
  // (voided purchases and orders.get), not by the subscription's latest order.
  if (
    sub.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED" ||
    sub.subscriptionState === "SUBSCRIPTION_STATE_REVOKED"
  ) {
    return {
      kind: "subscription.expired",
      provider: "google_play",
      eventId,
      eventType,
      environment,
      transactionId: sub.latestOrderId,
      originalTransactionId: purchaseToken,
      candidateCustomerKeys: candidateKeys,
      endedAt: parseExpiryDate(sub.lineItems[0]?.expiryTime) ?? input.occurredAt,
    };
  }

  const lineItem = sub.lineItems[0];
  const { amountMinor, taxMinor, currency } = await resolveExactPaidMoney(
    input.client,
    sub.latestOrderId,
    lineItem?.recurringPrice,
  );
  const attribution = await resolveClickIdForAndroidAccount(
    input.db,
    sub.obfuscatedExternalAccountId,
    input.claim
      ? {
          attributionId: input.claim.attributionId,
          externalAccountId: input.claim.externalAccountId,
          purchasedAt: input.occurredAt,
        }
      : undefined,
  );

  return {
    kind: "transaction.succeeded",
    provider: "google_play",
    eventId,
    eventType,
    environment,
    transactionId: sub.latestOrderId,
    originalTransactionId: purchaseToken,
    customerKey: primaryKey,
    candidateCustomerKeys: candidateKeys,
    paymentKey: googlePlayPaymentKey(sub.latestOrderId),
    productId: lineItem?.productId ?? input.fallbackProductId ?? "google_play_subscription",
    amountMinor,
    taxMinor,
    currency,
    occurredAt: input.occurredAt,
    // Renewals pay for the purchase that started this purchase token.
    purchasedAt: parseExpiryDate(sub.startTime) ?? undefined,
    isOneTime: false,
    subscriptionExpiresAt: parseExpiryDate(lineItem?.expiryTime),
    nextSyncAt: computeNextSyncAt(sub, input.now),
    attribution,
  };
}

export type ReportGooglePlayConversionResult =
  | {
      ok: true;
      duplicate: boolean;
      type: string;
      orderId: string;
      outcome: CanonicalOutcome;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };

/**
 * Primary zero-Pub/Sub Android ingestion path (`POST /api/track/conversion` with `platform: "android"`).
 *
 * Verifies the `purchaseToken` directly against Google Play Developer API v3 (`subscriptionsv2.get`
 * or `products.get` + `orders.get` for exact paid totals), never trusting client-supplied amounts
 * or states. Optionally verifies and binds an inline `attributionId + externalAccountId` pair when
 * `obfuscatedAccountId` holds the app's own user ID. Stores `subscriptionExpiresAt` + `nextSyncAt`
 * so the 12h reconciliation job tracks renewals automatically even without Cloud Pub/Sub configured.
 */
export async function reportGooglePlayConversion(input: {
  purchaseToken: string;
  productId?: string;
  purchaseKind?: "subscription" | "one_time";
  attributionId?: string;
  externalAccountId?: string;
  db: Database;
  env: GooglePlayEnv;
  jobs: JobSender;
  client?: GooglePlayClient;
  now?: () => Date;
}): Promise<ReportGooglePlayConversionResult> {
  const cfg = await readGooglePlayConfig(input.db, input.env);
  const now = (input.now ?? (() => new Date()))();
  const client = createConfiguredGooglePlayClient(cfg, input.client, () => now);
  if (!cfg.enabled || !cfg.packageName || !client) {
    return {
      ok: false,
      status: 503,
      code: "not_configured",
      message: "Google Play Billing is not configured",
    };
  }

  const environment = cfg.mode === "live" ? "Production" : "Sandbox";
  const token = input.purchaseToken.trim();

  if (input.purchaseKind === "one_time") {
    if (!input.productId?.trim()) {
      return {
        ok: false,
        status: 400,
        code: "missing_product_id",
        message: "productId is required when purchaseKind is 'one_time'",
      };
    }
    let purchase;
    try {
      purchase = await client.getProductPurchase(input.productId.trim(), token);
    } catch (error) {
      if (error instanceof GooglePlayApiError) {
        return {
          ok: false,
          status: error.status === 404 || error.status === 400 ? 404 : 502,
          code:
            error.status === 404 || error.status === 400
              ? "purchase_not_found"
              : "google_play_api_error",
          message: error.apiMessage ?? `Google Play API error (HTTP ${error.status})`,
        };
      }
      throw error;
    }

    if (cfg.mode === "live" && purchase.isTestPurchase) {
      return {
        ok: true,
        duplicate: false,
        type: "ONE_TIME_PURCHASE",
        orderId: purchase.orderId,
        outcome: { result: "ignored", reason: "test_purchase_in_live_mode" },
      };
    }

    const eventType =
      purchase.purchaseState === 1
        ? "ONE_TIME_CANCELED"
        : purchase.purchaseState === 0
          ? "ONE_TIME_PURCHASE"
          : purchase.purchaseState === 2
            ? "ONE_TIME_PENDING"
            : "ONE_TIME_UNKNOWN";
    const eventId =
      purchase.purchaseState === 1
        ? `gplay:otp-rev:${purchase.orderId}`
        : purchase.purchaseState === 0
          ? `gplay:otp:${purchase.orderId}`
          : `gplay:otp-pending:${purchase.orderId}`;

    let canonical: CanonicalBillingEvent;
    if (purchase.purchaseState === 1) {
      canonical = {
        kind: "transaction.refunded",
        provider: "google_play",
        eventId,
        eventType,
        environment,
        transactionId: purchase.orderId,
        originalTransactionId: token,
        paymentKey: googlePlayPaymentKey(purchase.orderId),
        reason: "google_play_canceled",
      };
    } else if (purchase.purchaseState !== 0) {
      canonical = {
        kind: "ignored",
        provider: "google_play",
        eventId,
        eventType,
        environment,
        transactionId: purchase.orderId,
        originalTransactionId: token,
        reason: purchase.purchaseState === 2 ? "purchase_pending" : "unsupported_purchase_state",
      };
    } else {
      let exact: { amountMinor: number; taxMinor: number; currency: string };
      try {
        exact = await resolveExactPaidMoney(client, purchase.orderId);
      } catch (error) {
        if (error instanceof GooglePlayApiError) {
          return {
            ok: false,
            status: 502,
            code: "google_play_api_error",
            message: error.apiMessage ?? `Google Play API error (HTTP ${error.status})`,
          };
        }
        throw error;
      }
      const { amountMinor, taxMinor, currency } = exact;
      const occurredAt = purchase.purchaseTimeMillis
        ? new Date(Number(purchase.purchaseTimeMillis))
        : now;
      const attribution = await resolveClickIdForAndroidAccount(
        input.db,
        purchase.obfuscatedExternalAccountId,
        {
          attributionId: input.attributionId,
          externalAccountId: input.externalAccountId,
          purchasedAt: occurredAt,
        },
      );
      const customerKey = googlePlayCustomerKey(token);
      canonical = {
        kind: "transaction.succeeded",
        provider: "google_play",
        eventId,
        eventType,
        environment,
        transactionId: purchase.orderId,
        originalTransactionId: token,
        customerKey,
        candidateCustomerKeys: [customerKey],
        paymentKey: googlePlayPaymentKey(purchase.orderId),
        productId: input.productId.trim(),
        amountMinor,
        taxMinor,
        currency,
        occurredAt,
        isOneTime: true,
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
    return { ok: true, duplicate, type: eventType, orderId: purchase.orderId, outcome };
  }

  // Subscription claim (default)
  let sub: GooglePlaySubscriptionV2;
  try {
    sub = await client.getSubscriptionV2(token);
  } catch (error) {
    if (error instanceof GooglePlayApiError) {
      return {
        ok: false,
        status: error.status === 404 || error.status === 400 ? 404 : 502,
        code:
          error.status === 404 || error.status === 400
            ? "purchase_not_found"
            : "google_play_api_error",
        message: error.apiMessage ?? `Google Play API error (HTTP ${error.status})`,
      };
    }
    throw error;
  }

  const eventType =
    sub.subscriptionState === "SUBSCRIPTION_STATE_REVOKED"
      ? "SUBSCRIPTION_REVOKED"
      : sub.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED"
        ? "SUBSCRIPTION_EXPIRED"
        : "SUBSCRIPTION_CLAIM";
  const eventId =
    sub.subscriptionState === "SUBSCRIPTION_STATE_REVOKED"
      ? `gplay:sub-rev:${sub.latestOrderId}`
      : sub.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED"
        ? `gplay:sub-exp:${token}:${sub.latestOrderId}`
        : `gplay:sub:${sub.latestOrderId}`;

  let canonical: CanonicalBillingEvent;
  try {
    canonical = await translateSubscriptionSnapshot({
      db: input.db,
      client,
      eventId,
      eventType,
      mode: cfg.mode,
      environment,
      purchaseToken: token,
      sub,
      fallbackProductId: input.productId?.trim() || undefined,
      occurredAt: sub.latestOrderId.includes("..")
        ? now
        : sub.startTime
          ? new Date(sub.startTime)
          : now,
      now,
      claim: {
        attributionId: input.attributionId,
        externalAccountId: input.externalAccountId,
      },
    });
  } catch (error) {
    if (error instanceof GooglePlayApiError) {
      return {
        ok: false,
        status: 502,
        code: "google_play_api_error",
        message: error.apiMessage ?? `Google Play API error (HTTP ${error.status})`,
      };
    }
    throw error;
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
    orderId: sub.latestOrderId,
    outcome,
  };
}

/** An amount without its tax, in minor units. */
const withoutTax = (total?: GooglePlayMoney, tax?: GooglePlayMoney) =>
  (total ? googlePlayMoneyToMinor(total) : 0) - (tax ? googlePlayMoneyToMinor(tax) : 0);

/**
 * What an order says was refunded: all of it, or the share its processed partial refunds (made
 * in Play Console) add up to, without tax like the commission's base; null when nothing is.
 */
function refundedShare(
  order: Awaited<ReturnType<NonNullable<GooglePlayClient["getOrder"]>>>,
): "all" | { amountMinor: number; ofMinor: number } | null {
  if (order.state === "REFUNDED") return "all";
  if (order.state !== "PARTIALLY_REFUNDED") return null;
  const ofMinor = withoutTax(order.total, order.tax);
  const amountMinor = (order.partialRefunds ?? [])
    .filter((refund) => refund.state === "PROCESSED_SUCCESSFULLY")
    .reduce((sum, refund) => sum + withoutTax(refund.total, refund.tax), 0);
  return ofMinor > 0 && amountMinor > 0 ? { amountMinor, ofMinor } : null;
}

export type SyncGooglePlayResult = {
  skipped: boolean;
  reason?: string;
  voidedFetched: number;
  voidedProcessed: number;
  subscriptionsChecked: number;
  subscriptionsUpdated: number;
  /** Orders of pending commissions read, and those found refunded. */
  ordersChecked?: number;
  ordersRefunded?: number;
  failed: number;
  syncedAt: string | null;
};

/**
 * Low-frequency reconciliation job (default every 12h + manual Admin trigger) for Google Play:
 * 1. Polls `purchases.voidedpurchases.list?type=1` for both subscription & one-time refunds.
 * 2. Performs targeted renewal checks via `subscriptionsv2.get` only for `gplay:*` referrals whose
 *    `nextSyncAt <= now`, stopping automatically once a subscription has been expired > 60 days.
 */
export async function syncGooglePlayReconciliation(input: {
  db: Database;
  env: GooglePlayEnv;
  jobs: JobSender;
  client?: GooglePlayClient;
  now?: () => Date;
  startTimeMs?: number;
}): Promise<SyncGooglePlayResult> {
  const cfg = await readGooglePlayConfig(input.db, input.env);
  const now = (input.now ?? (() => new Date()))();
  const client = createConfiguredGooglePlayClient(cfg, input.client, () => now);
  if (!cfg.enabled || !cfg.packageName || !client) {
    return {
      skipped: true,
      reason: "not_configured",
      voidedFetched: 0,
      voidedProcessed: 0,
      subscriptionsChecked: 0,
      subscriptionsUpdated: 0,
      failed: 0,
      syncedAt: cfg.lastSyncedAt,
    };
  }

  const environment = cfg.mode === "live" ? "Production" : "Sandbox";
  const endTime = now.getTime();
  // Voided purchases are listed by when they were voided, and Google can list one hours after
  // that: a window starting at the previous run would miss it for good. Every run reads all
  // of them; those already applied are duplicates (one event per order).
  const rawStart = input.startTimeMs ?? endTime - VOIDED_MAX_LOOKBACK_MS;
  const startTime = Math.max(endTime - VOIDED_MAX_LOOKBACK_MS, Math.min(rawStart, endTime - 1000));

  let voidedFetched = 0;
  let voidedProcessed = 0;
  let subscriptionsChecked = 0;
  let subscriptionsUpdated = 0;
  let failed = 0;

  // 1. Reconcile all voided/refunded purchases (subscriptions + one-time via type=1).
  if (client.listVoidedPurchases) {
    let token: string | undefined;
    for (let page = 0; page < MAX_VOIDED_PAGES; page++) {
      const res = await client.listVoidedPurchases({
        startTime,
        endTime,
        type: 1,
        token,
      });
      for (const item of res.voidedPurchases) {
        voidedFetched += 1;
        try {
          const result = await recordAndApplyCanonicalEvent({
            db: input.db,
            jobs: input.jobs,
            authSecret: input.env.AUTH_SECRET,
            event: {
              kind: "transaction.refunded",
              provider: "google_play",
              eventId: `gplay:void:${item.orderId}`,
              eventType: "VOIDED_PURCHASE_SYNC",
              environment,
              transactionId: item.orderId,
              originalTransactionId: item.purchaseToken,
              paymentKey: googlePlayPaymentKey(item.orderId),
              reason: "google_play_voided",
            },
            now,
          });
          if (!result.duplicate) voidedProcessed += 1;
        } catch (error) {
          failed += 1;
          console.error("[google-play] failed to reconcile voided purchase", error);
        }
      }
      if (!res.nextPageToken) break;
      token = res.nextPageToken;
    }
  }

  // 2. Targeted renewal / expiration checks for due Google Play subscriptions.
  const dueReferrals = await input.db
    .select()
    .from(referrals)
    .where(and(like(referrals.customerKey, "gplay:%"), lte(referrals.nextSyncAt, now)))
    .orderBy(asc(referrals.nextSyncAt))
    .limit(MAX_SUBSCRIPTIONS_PER_SYNC);

  for (const ref of dueReferrals) {
    const purchaseToken = ref.customerKey.slice("gplay:".length);
    if (!purchaseToken) continue;

    // Stop polling once past Google Play's 60-day post-expiry token validity window.
    if (
      ref.subscriptionExpiresAt &&
      now.getTime() - ref.subscriptionExpiresAt.getTime() >= TOKEN_EXPIRED_CUTOFF_MS
    ) {
      await input.db
        .update(referrals)
        .set({
          subscriptionStatus: "expired",
          subscriptionEndedAt: ref.subscriptionEndedAt ?? ref.subscriptionExpiresAt,
          nextSyncAt: null,
          updatedAt: now,
        })
        .where(eq(referrals.id, ref.id));
      continue;
    }

    subscriptionsChecked += 1;
    try {
      const sub = await client.getSubscriptionV2(purchaseToken);
      const isExpired = sub.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED";
      const isRevoked = sub.subscriptionState === "SUBSCRIPTION_STATE_REVOKED";
      const eventId = isRevoked
        ? `gplay:sync-rev:${sub.latestOrderId}`
        : isExpired
          ? `gplay:sync-exp:${purchaseToken}:${sub.latestOrderId}`
          : `gplay:sync:${sub.latestOrderId}`;
      const eventType = isRevoked
        ? "SUBSCRIPTION_REVOKED_SYNC"
        : isExpired
          ? "SUBSCRIPTION_EXPIRED_SYNC"
          : "SUBSCRIPTION_RENEWAL_SYNC";

      const canonical = await translateSubscriptionSnapshot({
        db: input.db,
        client,
        eventId,
        eventType,
        mode: cfg.mode,
        environment,
        purchaseToken,
        sub,
        occurredAt: now,
        now,
      });

      const result = await recordAndApplyCanonicalEvent({
        db: input.db,
        jobs: input.jobs,
        authSecret: input.env.AUTH_SECRET,
        event: canonical,
        now,
      });

      // Always advance nextSyncAt even if the latest order was already recorded (grace period / unchanged period).
      if (result.duplicate && !isExpired && !isRevoked) {
        await input.db
          .update(referrals)
          .set({
            subscriptionExpiresAt: parseExpiryDate(sub.lineItems[0]?.expiryTime),
            nextSyncAt: computeNextSyncAt(sub, now),
            updatedAt: now,
          })
          .where(eq(referrals.id, ref.id));
      } else {
        subscriptionsUpdated += 1;
      }
    } catch (error) {
      if (error instanceof GooglePlayApiError && (error.status === 410 || error.status === 404)) {
        // Token expired (>60d) or gone — stop polling cleanly.
        await input.db
          .update(referrals)
          .set({
            subscriptionStatus: "expired",
            subscriptionEndedAt: ref.subscriptionEndedAt ?? now,
            nextSyncAt: null,
            updatedAt: now,
          })
          .where(eq(referrals.id, ref.id));
        continue;
      }
      failed += 1;
      console.error("[google-play] failed to poll subscription", ref.id, error);
    }
  }

  // 3. A refund without revoke shows only on the order: orders.get says REFUNDED at once, while
  // in live runs voided purchases had not listed one hours later and no notification came. The
  // orders of pending commissions are read, those maturing first; approved ones stay (Q4).
  let ordersChecked = 0;
  let ordersRefunded = 0;
  if (client.getOrder) {
    const pending = await input.db
      .select({ paymentKey: commissionEntries.paymentKey })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          eq(commissionEntries.state, "pending"),
          like(commissionEntries.paymentKey, "gplay:%"),
        ),
      )
      .orderBy(asc(commissionEntries.availableAt))
      .limit(MAX_ORDERS_PER_SYNC);
    for (const { paymentKey } of pending) {
      const orderId = paymentKey?.slice("gplay:".length);
      if (!orderId) continue;
      ordersChecked += 1;
      try {
        const order = await client.getOrder(orderId);
        const refunded = refundedShare(order);
        if (!refunded) continue;
        const result = await recordAndApplyCanonicalEvent({
          db: input.db,
          jobs: input.jobs,
          authSecret: input.env.AUTH_SECRET,
          event: {
            kind: "transaction.refunded",
            provider: "google_play",
            // A partial refund's event names its cumulative amount: each further one is new.
            eventId:
              refunded === "all"
                ? `gplay:order-refund:${orderId}`
                : `gplay:order-refund:${orderId}:${refunded.amountMinor}`,
            eventType: refunded === "all" ? "ORDER_REFUNDED_SYNC" : "ORDER_PARTIALLY_REFUNDED_SYNC",
            environment,
            transactionId: orderId,
            paymentKey: googlePlayPaymentKey(orderId),
            reason: "google_play_refunded",
            ...(refunded === "all" ? {} : { refunded }),
          },
          now,
        });
        if (!result.duplicate) ordersRefunded += 1;
      } catch (error) {
        if (error instanceof GooglePlayApiError && (error.status === 404 || error.status === 403)) {
          continue;
        }
        failed += 1;
        console.error("[google-play] failed to check an order", orderId, error);
      }
    }
  }

  await touchGooglePlayLastSyncedAt(input.db, now);
  return {
    skipped: false,
    voidedFetched,
    voidedProcessed,
    subscriptionsChecked,
    subscriptionsUpdated,
    ordersChecked,
    ordersRefunded,
    failed,
    syncedAt: now.toISOString(),
  };
}

function eventTypeLabel(parsed: ParsedGooglePlayRtdn): string {
  const n = parsed.notification;
  if (n.testNotification) return "TEST";
  if (n.voidedPurchaseNotification) return "VOIDED_PURCHASE";
  if (n.subscriptionNotification) {
    return `SUBSCRIPTION_${n.subscriptionNotification.notificationType}`;
  }
  if (n.oneTimeProductNotification) {
    return `ONE_TIME_${n.oneTimeProductNotification.notificationType}`;
  }
  return "UNKNOWN";
}

async function translateGooglePlayRtdn(input: {
  db: Database;
  eventId: string;
  eventType: string;
  mode: "sandbox" | "live";
  environment: string;
  client: GooglePlayClient;
  parsed: ParsedGooglePlayRtdn;
  now: Date;
}): Promise<CanonicalBillingEvent> {
  const { notification } = input.parsed;
  const occurredAt = notification.eventTimeMillis
    ? new Date(Number(notification.eventTimeMillis))
    : input.now;

  if (notification.testNotification) {
    return {
      kind: "test",
      provider: "google_play",
      eventId: input.eventId,
      eventType: input.eventType,
      environment: input.environment,
      extraOutcome: { packageName: notification.packageName },
    };
  }

  if (notification.voidedPurchaseNotification) {
    const voided = notification.voidedPurchaseNotification;
    return {
      kind: "transaction.refunded",
      provider: "google_play",
      eventId: input.eventId,
      eventType: input.eventType,
      environment: input.environment,
      transactionId: voided.orderId,
      originalTransactionId: voided.purchaseToken,
      paymentKey: googlePlayPaymentKey(voided.orderId),
      reason: "google_play_voided",
    };
  }

  if (notification.oneTimeProductNotification) {
    const otp = notification.oneTimeProductNotification;
    const action = classifyGooglePlayOneTimeNotification(otp.notificationType);
    if (action === "ignore") {
      return {
        kind: "ignored",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        originalTransactionId: otp.purchaseToken,
      };
    }
    const purchase = await input.client.getProductPurchase(otp.sku, otp.purchaseToken);
    if (input.mode === "live" && purchase.isTestPurchase) {
      return {
        kind: "ignored",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        transactionId: purchase.orderId,
        originalTransactionId: otp.purchaseToken,
        reason: "test_purchase_in_live_mode",
      };
    }
    if (action === "reversal") {
      return {
        kind: "transaction.refunded",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        transactionId: purchase.orderId,
        originalTransactionId: otp.purchaseToken,
        paymentKey: googlePlayPaymentKey(purchase.orderId),
        reason: "google_play_canceled",
      };
    }
    const { amountMinor, taxMinor, currency } = await resolveExactPaidMoney(
      input.client,
      purchase.orderId,
    );
    const attribution = await resolveClickIdForAndroidAccount(
      input.db,
      purchase.obfuscatedExternalAccountId,
    );
    const customerKey = googlePlayCustomerKey(otp.purchaseToken);
    return {
      kind: "transaction.succeeded",
      provider: "google_play",
      eventId: input.eventId,
      eventType: input.eventType,
      environment: input.environment,
      transactionId: purchase.orderId,
      originalTransactionId: otp.purchaseToken,
      customerKey,
      candidateCustomerKeys: [customerKey],
      paymentKey: googlePlayPaymentKey(purchase.orderId),
      productId: otp.sku,
      amountMinor,
      taxMinor,
      currency,
      occurredAt,
      isOneTime: true,
      attribution,
    };
  }

  if (notification.subscriptionNotification) {
    const subEvent = notification.subscriptionNotification;
    const action = classifyGooglePlaySubscriptionNotification(subEvent.notificationType);
    if (action === "ignore") {
      return {
        kind: "ignored",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        originalTransactionId: subEvent.purchaseToken,
        extraOutcome: { notificationType: subEvent.notificationType },
      };
    }

    const sub = await input.client.getSubscriptionV2(subEvent.purchaseToken);
    if (input.mode === "live" && sub.isTestPurchase) {
      return {
        kind: "ignored",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        transactionId: sub.latestOrderId,
        originalTransactionId: subEvent.purchaseToken,
        reason: "test_purchase_in_live_mode",
      };
    }

    if (action === "reversal") {
      return {
        kind: "transaction.refunded",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        transactionId: sub.latestOrderId,
        originalTransactionId: subEvent.purchaseToken,
        paymentKey: googlePlayPaymentKey(sub.latestOrderId),
        reason: "google_play_revoked",
      };
    }

    if (action === "subscription_ended") {
      const candidateKeys = sub.linkedPurchaseToken
        ? [
            googlePlayCustomerKey(subEvent.purchaseToken),
            googlePlayCustomerKey(sub.linkedPurchaseToken),
          ]
        : [googlePlayCustomerKey(subEvent.purchaseToken)];
      return {
        kind: "subscription.expired",
        provider: "google_play",
        eventId: input.eventId,
        eventType: input.eventType,
        environment: input.environment,
        transactionId: sub.latestOrderId,
        originalTransactionId: subEvent.purchaseToken,
        candidateCustomerKeys: candidateKeys,
        endedAt: occurredAt,
      };
    }

    return translateSubscriptionSnapshot({
      db: input.db,
      client: input.client,
      eventId: input.eventId,
      eventType: input.eventType,
      mode: input.mode,
      environment: input.environment,
      purchaseToken: subEvent.purchaseToken,
      sub,
      fallbackProductId: subEvent.subscriptionId,
      occurredAt,
      now: input.now,
    });
  }

  return {
    kind: "ignored",
    provider: "google_play",
    eventId: input.eventId,
    eventType: input.eventType,
    environment: input.environment,
    reason: "unsupported_notification",
  };
}

/**
 * Optional real-time Cloud Pub/Sub Push webhook handler for Google Play RTDN
 * (`POST /api/webhooks/google-play?token=...`). Translates RTDN messages into the same
 * `CanonicalBillingEvent` pipeline as `reportGooglePlayConversion` and `syncGooglePlayReconciliation`.
 */
export async function ingestGooglePlayWebhook(input: {
  request: Request;
  db: Database;
  env: GooglePlayEnv;
  jobs: JobSender;
  /** Optional injected API client for tests. */
  client?: GooglePlayClient;
  now?: () => Date;
}): Promise<Response> {
  const cfg = await readGooglePlayConfig(input.db, input.env);
  if (!cfg.enabled || !cfg.packageName || !cfg.serviceAccount || !cfg.webhookToken) {
    return errorResponse(503, "not_configured", "Google Play Billing is not configured");
  }

  if (!verifyGooglePlayWebhookToken(input.request, cfg.webhookToken)) {
    return errorResponse(401, "invalid_token", "Invalid Google Play Pub/Sub verification token");
  }

  let rawBody: string;
  try {
    rawBody = await readBodyText(input.request, MAX_GOOGLE_PLAY_WEBHOOK_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return errorResponse(413, "payload_too_large", "Webhook payload too large");
    }
    throw error;
  }

  let parsed: ParsedGooglePlayRtdn;
  try {
    parsed = parseGooglePlayPubSubEnvelope(rawBody, { expectedPackageName: cfg.packageName });
  } catch (error) {
    if (error instanceof GooglePlayRtdnError) {
      return errorResponse(400, error.code, error.message);
    }
    return errorResponse(400, "invalid_rtdn", "Failed to parse Google Play RTDN payload");
  }

  const now = (input.now ?? (() => new Date()))();
  const eventId = `gplay:${parsed.messageId}`;
  const eventType = eventTypeLabel(parsed);
  const environment = cfg.mode === "live" ? "Production" : "Sandbox";
  const client = createConfiguredGooglePlayClient(cfg, input.client, () => now);
  if (!client) {
    return errorResponse(503, "not_configured", "Google Play Billing is not configured");
  }

  const canonical = await translateGooglePlayRtdn({
    db: input.db,
    eventId,
    eventType,
    mode: cfg.mode,
    environment,
    client,
    parsed,
    now,
  });

  const { duplicate, outcome } = await recordAndApplyCanonicalEvent({
    db: input.db,
    jobs: input.jobs,
    authSecret: input.env.AUTH_SECRET,
    event: canonical,
    now,
  });

  if (duplicate) {
    return json({ received: true, duplicate: true, type: eventType });
  }
  return json({ received: true, duplicate: false, type: eventType, outcome });
}
