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
import {
  createId,
  decideAttribution,
  type LedgerEntry,
  planEarning,
  planReversal,
} from "@betterrewards/core";
import { and, asc, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Database, Transaction as Tx } from "../db/index";
import {
  billingProviderEvents,
  clicks,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  partners as partnerTable,
  programs,
  referrals,
} from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { installCheckClickId, recordAttributionCheck } from "../services/install";
import { loadAttributionPartners, loadPartnerTerms } from "../services/terms";
import {
  type AppleIapEnv,
  type AppleIapResolvedConfig,
  readAppleIapConfig,
  touchAppleLastSyncedAt,
} from "./apple-config";

const ISO_CURRENCY = /^[a-z]{3}$/;
const INITIAL_HISTORY_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const OVERLAP_WINDOW_MS = 10 * 60 * 1000;
const SANDBOX_MAX_LOOKBACK_MS = 29 * 24 * 60 * 60 * 1000;
const PRODUCTION_MAX_LOOKBACK_MS = 179 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_PAGES = 25;

type Outcome = Record<string, unknown> & { result: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function entryColumns(entry: LedgerEntry) {
  return {
    id: entry.id,
    partnerId: entry.partnerId,
    referralId: entry.referralId,
    kind: entry.kind,
    amount: entry.amount,
    currency: entry.currency,
    availableAt: entry.availableAt,
    paymentKey: entry.paymentKey,
    reversesEntryId: entry.reversesEntryId,
    createdAt: entry.createdAt,
  };
}

function toLedgerEntry(row: typeof commissionEntries.$inferSelect): LedgerEntry {
  return {
    id: row.id,
    partnerId: row.partnerId,
    referralId: row.referralId,
    kind: row.kind,
    amount: row.amount,
    currency: row.currency,
    state: row.state,
    availableAt: row.availableAt,
    paymentKey: row.paymentKey,
    reversesEntryId: row.reversesEntryId,
    createdAt: row.createdAt,
  };
}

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

async function resolveClickIdForAppleToken(tx: Tx, token: string): Promise<string | null> {
  const normalized = token.trim().toLowerCase();
  const [bound] = await tx
    .select({ clickId: mobileAttributionTokens.clickId })
    .from(mobileAttributionTokens)
    .where(
      and(
        eq(mobileAttributionTokens.platform, "ios"),
        eq(mobileAttributionTokens.externalAccountId, normalized),
      ),
    );
  if (bound?.clickId) return bound.clickId;
  return appAccountTokenToClickId(normalized);
}

async function resolveAppleReferral(
  tx: Tx,
  input: {
    transaction: AppleDecodedTransaction;
    notificationType: string;
    occurredAt: Date;
    installCheckId: string | null;
  },
): Promise<{ referral: typeof referrals.$inferSelect | null; decision: string }> {
  const customerKey = appleCustomerKey(input.transaction.originalTransactionId);
  const [existing] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, customerKey));
  if (existing) return { referral: existing, decision: "existing" };

  const rawToken = input.transaction.appAccountToken;
  const clickId = rawToken ? await resolveClickIdForAppleToken(tx, rawToken) : null;

  if (clickId && input.installCheckId && clickId === input.installCheckId) {
    await recordAttributionCheck(tx, input.occurredAt);
    return { referral: null, decision: "install_check" };
  }

  // Fallback for VIP external App Store Offer Code links (no appAccountToken): match partner.appleOfferId.
  const offerIdentifier = input.transaction.offerIdentifier?.trim();
  const [offerPartner] =
    offerIdentifier && !clickId
      ? await tx
          .select({ id: partnerTable.id })
          .from(partnerTable)
          .where(eq(partnerTable.appleOfferId, offerIdentifier))
      : [];

  const [click] = clickId
    ? await tx
        .select({ clickId: clicks.id, partnerId: clicks.partnerId, createdAt: clicks.createdAt })
        .from(clicks)
        .where(eq(clicks.id, clickId))
    : [];

  if (!click && !offerPartner) return { referral: null, decision: "no_signal" };

  const partners = await loadAttributionPartners(
    tx,
    [offerPartner?.id, click?.partnerId].filter((id): id is string => Boolean(id)),
  );
  const decision = decideAttribution({
    existingReferral: null,
    promotionCodePartnerId: offerPartner?.id ?? null,
    click: click ?? null,
    partners,
    occurredAt: input.occurredAt,
  });
  if (decision.kind !== "new") {
    return { referral: null, decision: decision.kind === "none" ? decision.reason : decision.kind };
  }

  await tx
    .insert(referrals)
    .values({
      id: createId("ref"),
      partnerId: decision.partnerId,
      stripeCustomerId: customerKey,
      source: decision.source,
      clickId: decision.clickId,
      promotionCodeId: null,
      subscriptionStatus: input.notificationType === "ONE_TIME_CHARGE" ? null : "active",
    })
    .onConflictDoNothing({ target: referrals.stripeCustomerId });

  const [created] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, customerKey));
  return { referral: created ?? null, decision: `new_${decision.source}` };
}

async function processAppleEarning(
  db: Database,
  input: {
    eventId: string;
    notificationType: string;
    transaction: AppleDecodedTransaction;
    occurredAt: Date;
    now: Date;
    installCheckId: string | null;
  },
): Promise<Outcome> {
  return db.transaction(async (tx) => {
    const { referral, decision } = await resolveAppleReferral(tx, {
      transaction: input.transaction,
      notificationType: input.notificationType,
      occurredAt: input.occurredAt,
      installCheckId: input.installCheckId,
    });
    if (!referral) return { result: "unattributed", reason: decision };

    const currency = input.transaction.currency?.trim().toLowerCase() ?? "";
    const rawPrice = input.transaction.price ?? 0;
    if (rawPrice <= 0 || !ISO_CURRENCY.test(currency)) {
      return { result: "skipped", reason: "nothing_paid", referralId: referral.id, decision };
    }
    const amountMinor = appleMilliunitsToMinor(rawPrice, currency);
    if (amountMinor <= 0) {
      return { result: "skipped", reason: "nothing_paid", referralId: referral.id, decision };
    }

    const terms = await loadPartnerTerms(tx, referral.partnerId);
    if (!terms) return { result: "skipped", reason: "partner_missing", referralId: referral.id };

    const [first] = await tx
      .select({ createdAt: commissionEntries.createdAt })
      .from(commissionEntries)
      .where(
        and(eq(commissionEntries.referralId, referral.id), eq(commissionEntries.kind, "earning")),
      )
      .orderBy(asc(commissionEntries.createdAt))
      .limit(1);

    const plan = planEarning({
      payment: {
        paymentKey: applePaymentKey(input.transaction.transactionId),
        currency,
        occurredAt: input.occurredAt,
        lineItems: [
          {
            amount: amountMinor,
            taxAmount: 0,
            stripeProductId: input.transaction.productId,
          },
        ],
      },
      partnerId: terms.partnerId,
      partnerStatus: terms.status,
      referralId: referral.id,
      firstEarnedAt: first?.createdAt,
      program: terms.program,
      override: terms.override,
      now: input.now,
    });
    if (plan.action === "skip") {
      return { result: "skipped", reason: plan.reason, referralId: referral.id, decision };
    }

    const inserted = await tx
      .insert(commissionEntries)
      .values({
        ...entryColumns(plan.entry),
        programId: terms.programId,
        commissionableRevenue: plan.commissionableRevenue,
        stripeEventId: input.eventId,
      })
      .onConflictDoNothing()
      .returning({ id: commissionEntries.id });
    if (inserted.length === 0) {
      return { result: "skipped", reason: "already_earned", referralId: referral.id, decision };
    }

    const eligible = new Set(terms.program.eligibleStripeProductIds);
    await tx.insert(commissionEntryItems).values({
      entryId: plan.entry.id,
      position: 0,
      stripeProductId: input.transaction.productId,
      amount: amountMinor,
      eligible: eligible.size === 0 || eligible.has(input.transaction.productId),
    });

    return {
      result: "earned",
      entryId: plan.entry.id,
      amount: plan.entry.amount,
      currency: plan.entry.currency,
      referralId: referral.id,
      decision,
    };
  });
}

async function processAppleReversal(
  db: Database,
  input: {
    eventId: string;
    notificationType: string;
    transaction: AppleDecodedTransaction;
    now: Date;
  },
): Promise<Outcome> {
  const paymentKey = applePaymentKey(input.transaction.transactionId);
  const reason = input.notificationType === "REVOKE" ? "apple_revoke" : "apple_refund";

  return db.transaction(async (tx) => {
    const [earning] = await tx
      .select()
      .from(commissionEntries)
      .where(
        and(eq(commissionEntries.kind, "earning"), eq(commissionEntries.paymentKey, paymentKey)),
      )
      .for("update");
    if (!earning) return { result: "skipped", reason: "no_earning_for_payment" };

    const reversals = await tx
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, earning.id));

    const chargeAmount = earning.commissionableRevenue ?? earning.amount;
    const plan = planReversal({
      earning: toLedgerEntry(earning),
      existingReversals: reversals.map(toLedgerEntry),
      chargeAmount,
      reversedAmount: chargeAmount,
      now: input.now,
    });
    if (plan.action === "none") {
      return { result: "skipped", reason: plan.reason, entryId: earning.id };
    }
    if (plan.action === "reverse") {
      await tx.insert(commissionEntries).values({
        ...entryColumns(plan.entry),
        programId: earning.programId,
        stripeEventId: input.eventId,
      });
      return { result: "reversed", entryId: plan.entry.id, amount: plan.entry.amount };
    }

    await tx
      .update(commissionEntries)
      .set({ state: "void", voidReason: reason })
      .where(
        and(inArray(commissionEntries.id, plan.entryIds), eq(commissionEntries.state, "pending")),
      );
    return { result: "voided", entryIds: plan.entryIds };
  });
}

async function processAppleSubscriptionEnded(
  db: Database,
  originalTransactionId: string,
  endedAt: Date,
): Promise<Outcome> {
  const customerKey = appleCustomerKey(originalTransactionId);
  const updated = await db
    .update(referrals)
    .set({ subscriptionStatus: "expired", subscriptionEndedAt: endedAt })
    .where(eq(referrals.stripeCustomerId, customerKey))
    .returning({ id: referrals.id });
  return updated.length > 0
    ? { result: "subscription_ended", referralId: updated[0]?.id }
    : { result: "skipped", reason: "customer_not_referred" };
}

async function dispatchAppleNotification(input: {
  db: Database;
  jobs: JobSender;
  authSecret: string;
  eventId: string;
  verified: VerifiedAppleNotification;
  now: Date;
}): Promise<Outcome> {
  const { notification, transaction, renewalInfo } = input.verified;
  const action = classifyAppleNotification(notification.notificationType);
  const occurredAt = transaction?.purchaseDate
    ? new Date(transaction.purchaseDate)
    : notification.signedDate
      ? new Date(notification.signedDate)
      : input.now;

  if (action === "test") {
    return {
      result: "test_received",
      notificationUUID: notification.notificationUUID,
      environment: input.verified.environment,
      bundleId: input.verified.bundleId,
    };
  }
  if (action === "earning") {
    if (!transaction) return { result: "skipped", reason: "missing_transaction" };
    if (transaction.inAppOwnershipType === "FAMILY_SHARED") {
      return { result: "ignored", reason: "family_shared" };
    }
    const outcome = await processAppleEarning(input.db, {
      eventId: input.eventId,
      notificationType: notification.notificationType,
      transaction,
      occurredAt,
      now: input.now,
      installCheckId: installCheckClickId(input.authSecret),
    });
    if (outcome.result === "earned" && typeof outcome.entryId === "string") {
      await input.jobs.send(
        QUEUES.notification,
        { type: "commission_earned", entryId: outcome.entryId },
        { singletonKey: `earned:${outcome.entryId}` },
      );
    }
    return outcome;
  }
  if (action === "reversal") {
    if (!transaction) return { result: "skipped", reason: "missing_transaction" };
    return processAppleReversal(input.db, {
      eventId: input.eventId,
      notificationType: notification.notificationType,
      transaction,
      now: input.now,
    });
  }
  if (action === "subscription_ended") {
    const originalId =
      transaction?.originalTransactionId ?? renewalInfo?.originalTransactionId ?? null;
    if (!originalId) return { result: "skipped", reason: "missing_original_transaction" };
    return processAppleSubscriptionEnded(input.db, originalId, occurredAt);
  }
  return { result: "ignored", notificationType: notification.notificationType };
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

export type ReportAppleTransactionResult =
  | {
      ok: true;
      duplicate: boolean;
      type: string;
      transactionId: string;
      outcome: Outcome;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };

/**
 * Primary Apple App Store IAP ingestion path (`POST /api/track/apple-transaction`).
 *
 * Never trusts client-supplied amounts or states: fetches the Apple-signed `signedTransactionInfo`
 * JWS directly from Apple's `Get Transaction Info` API using the owner's `.p8` key, verifies the
 * Apple Root CA `x5c` certificate chain, enforces bundleId + environment isolation, and handles
 * purchases (paid & $0 trial), renewals, one-time purchases, Family Sharing ignores, and refunds
 * (`revocationDate`).
 */
export async function reportAppleTransaction(input: {
  transactionId: string;
  db: Database;
  env: AppleIapEnv;
  jobs: JobSender;
  now?: () => Date;
  client?: AppleAppStoreClient;
  fetch?: typeof fetch;
  /** Test-only override for Apple Root CA SHA-256 fingerprints. */
  trustedRootFingerprints?: readonly string[];
  skipDateCheck?: boolean;
}): Promise<ReportAppleTransactionResult> {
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
  const eventId =
    action === "reversal"
      ? `apple:tx-rev:${transaction.transactionId}`
      : `apple:tx:${transaction.transactionId}`;

  const inserted = await input.db
    .insert(billingProviderEvents)
    .values({
      id: eventId,
      provider: "apple_iap",
      eventType,
      environment: transaction.environment ?? cfg.environment,
      transactionId: transaction.transactionId,
      originalTransactionId: transaction.originalTransactionId,
      status: "received",
    })
    .onConflictDoNothing({ target: billingProviderEvents.id })
    .returning({ id: billingProviderEvents.id });

  if (inserted.length === 0) {
    return {
      ok: true,
      duplicate: true,
      type: eventType,
      transactionId: transaction.transactionId,
      outcome: { result: "duplicate" },
    };
  }

  try {
    let outcome: Outcome;
    if (action === "ignore") {
      outcome = { result: "ignored", reason: "family_shared" };
    } else if (action === "reversal") {
      outcome = await processAppleReversal(input.db, {
        eventId,
        notificationType: "REFUND",
        transaction,
        now,
      });
    } else {
      const occurredAt = transaction.purchaseDate ? new Date(transaction.purchaseDate) : now;
      outcome = await processAppleEarning(input.db, {
        eventId,
        notificationType: eventType,
        transaction,
        occurredAt,
        now,
        installCheckId: installCheckClickId(input.env.AUTH_SECRET),
      });
      if (outcome.result === "earned" && typeof outcome.entryId === "string") {
        await input.jobs.send(
          QUEUES.notification,
          { type: "commission_earned", entryId: outcome.entryId },
          { singletonKey: `earned:${outcome.entryId}` },
        );
      }
    }

    await input.db
      .update(billingProviderEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        outcome,
        error: null,
        processedAt: now,
      })
      .where(eq(billingProviderEvents.id, eventId));

    return {
      ok: true,
      duplicate: false,
      type: eventType,
      transactionId: transaction.transactionId,
      outcome,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.db
      .update(billingProviderEvents)
      .set({ status: "failed", error: message })
      .where(eq(billingProviderEvents.id, eventId));
    throw error;
  }
}

async function processAppleSignedNotification(input: {
  signedPayload: string;
  cfg: AppleIapResolvedConfig;
  db: Database;
  authSecret: string;
  jobs: JobSender;
  now: Date;
  trustedRootFingerprints?: readonly string[];
  skipDateCheck?: boolean;
}): Promise<{ duplicate: boolean; type: string; outcome?: Outcome }> {
  const verified: VerifiedAppleNotification = verifyAppleNotificationV2(input.signedPayload, {
    expectedBundleId: input.cfg.bundleId ?? undefined,
    expectedEnvironment: input.cfg.environment,
    trustedRootFingerprints: input.trustedRootFingerprints,
    now: input.now,
    skipDateCheck: input.skipDateCheck,
  });

  const eventId = `apple:${verified.notification.notificationUUID}`;
  const inserted = await input.db
    .insert(billingProviderEvents)
    .values({
      id: eventId,
      provider: "apple_iap",
      eventType: verified.notification.notificationType,
      environment: verified.environment ?? input.cfg.environment,
      transactionId: verified.transaction?.transactionId ?? null,
      originalTransactionId:
        verified.transaction?.originalTransactionId ??
        verified.renewalInfo?.originalTransactionId ??
        null,
      status: "received",
    })
    .onConflictDoNothing({ target: billingProviderEvents.id })
    .returning({ id: billingProviderEvents.id });

  if (inserted.length === 0) {
    return { duplicate: true, type: verified.notification.notificationType };
  }

  try {
    const outcome = await dispatchAppleNotification({
      db: input.db,
      jobs: input.jobs,
      authSecret: input.authSecret,
      eventId,
      verified,
      now: input.now,
    });
    await input.db
      .update(billingProviderEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        outcome,
        error: null,
        processedAt: input.now,
      })
      .where(eq(billingProviderEvents.id, eventId));
    return { duplicate: false, type: verified.notification.notificationType, outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.db
      .update(billingProviderEvents)
      .set({ status: "failed", error: message })
      .where(eq(billingProviderEvents.id, eventId));
    throw error;
  }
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
 *
 * Catches silent renewals (`DID_RENEW`), silent refunds (`REFUND` / `REVOKE`), expirations
 * (`EXPIRED`), and missed client reports without taking over the owner's App Store Connect
 * Server Notification URL.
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
        const result = await processAppleSignedNotification({
          signedPayload: item.signedPayload,
          cfg,
          db: input.db,
          authSecret: input.env.AUTH_SECRET,
          jobs: input.jobs,
          now,
          trustedRootFingerprints: input.trustedRootFingerprints,
          skipDateCheck: input.skipDateCheck,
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
 * configured In-App Purchase `.p8` key. Only signs the `appleOfferId` explicitly configured on
 * the click's program (or partner), preventing abuse of the server key for arbitrary offers.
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
