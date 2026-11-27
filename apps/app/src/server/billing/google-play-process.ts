import {
  classifyGooglePlaySubscriptionNotification,
  createGooglePlayClient,
  type GooglePlayClient,
  googlePlayCustomerKey,
  googlePlayMoneyToMinor,
  googlePlayPaymentKey,
  GooglePlayRtdnError,
  type ParsedGooglePlayRtdn,
  parseGooglePlayPubSubEnvelope,
  verifyGooglePlayWebhookToken,
} from "@betterrewards/google-play";
import {
  createId,
  decideAttribution,
  type LedgerEntry,
  planEarning,
  planReversal,
} from "@betterrewards/core";
import { isClickId } from "@betterrewards/sdk";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database, Transaction as Tx } from "../db/index";
import {
  billingProviderEvents,
  clicks,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  referrals,
} from "../db/schema/index";
import { BodyTooLargeError, errorResponse, json, readBodyText } from "../http";
import { type JobSender, QUEUES } from "../queue";
import { installCheckClickId, recordAttributionCheck } from "../services/install";
import { loadAttributionPartners, loadPartnerTerms } from "../services/terms";
import { type GooglePlayEnv, readGooglePlayConfig } from "./google-play-config";

const MAX_GOOGLE_PLAY_WEBHOOK_BYTES = 1024 * 1024;
const ISO_CURRENCY = /^[a-z]{3}$/;

type Outcome = Record<string, unknown> & { result: string };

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

async function resolveClickIdForAndroidAccount(
  tx: Tx,
  obfuscatedAccountId: string,
): Promise<string | null> {
  const trimmed = obfuscatedAccountId.trim();
  const [bound] = await tx
    .select({ clickId: mobileAttributionTokens.clickId })
    .from(mobileAttributionTokens)
    .where(
      and(
        eq(mobileAttributionTokens.platform, "android"),
        eq(mobileAttributionTokens.externalAccountId, trimmed),
      ),
    );
  if (bound?.clickId) return bound.clickId;
  return isClickId(trimmed) ? trimmed : null;
}

async function resolveGooglePlayReferral(
  tx: Tx,
  input: {
    purchaseToken: string;
    linkedPurchaseToken?: string;
    obfuscatedExternalAccountId?: string;
    occurredAt: Date;
    installCheckId: string | null;
  },
): Promise<{ referral: typeof referrals.$inferSelect | null; decision: string }> {
  const primaryKey = googlePlayCustomerKey(input.purchaseToken);
  const candidateKeys = input.linkedPurchaseToken
    ? [primaryKey, googlePlayCustomerKey(input.linkedPurchaseToken)]
    : [primaryKey];

  const [existing] = await tx
    .select()
    .from(referrals)
    .where(inArray(referrals.stripeCustomerId, candidateKeys));
  if (existing) return { referral: existing, decision: "existing" };

  const rawAccount = input.obfuscatedExternalAccountId;
  const clickId = rawAccount ? await resolveClickIdForAndroidAccount(tx, rawAccount) : null;
  if (!clickId) return { referral: null, decision: "no_signal" };

  if (input.installCheckId && clickId === input.installCheckId) {
    await recordAttributionCheck(tx, input.occurredAt);
    return { referral: null, decision: "install_check" };
  }

  const [click] = await tx
    .select({ clickId: clicks.id, partnerId: clicks.partnerId, createdAt: clicks.createdAt })
    .from(clicks)
    .where(eq(clicks.id, clickId));

  const partners = await loadAttributionPartners(tx, click ? [click.partnerId] : []);
  const decision = decideAttribution({
    existingReferral: null,
    promotionCodePartnerId: null,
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
      stripeCustomerId: primaryKey,
      source: decision.source,
      clickId: decision.clickId,
      promotionCodeId: null,
      subscriptionStatus: "active",
    })
    .onConflictDoNothing({ target: referrals.stripeCustomerId });

  const [created] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, primaryKey));
  return { referral: created ?? null, decision: `new_${decision.source}` };
}

async function applyGooglePlayReversal(
  db: Database,
  input: {
    eventId: string;
    orderId: string;
    reason: string;
    now: Date;
  },
): Promise<Outcome> {
  const paymentKey = googlePlayPaymentKey(input.orderId);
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
      .set({ state: "void", voidReason: input.reason })
      .where(
        and(inArray(commissionEntries.id, plan.entryIds), eq(commissionEntries.state, "pending")),
      );
    return { result: "voided", entryIds: plan.entryIds };
  });
}

async function dispatchGooglePlayNotification(input: {
  db: Database;
  jobs: JobSender;
  authSecret: string;
  eventId: string;
  mode: "sandbox" | "live";
  client: GooglePlayClient;
  parsed: ParsedGooglePlayRtdn;
  now: Date;
}): Promise<{
  outcome: Outcome;
  transactionId: string | null;
  originalTransactionId: string | null;
}> {
  const { notification } = input.parsed;
  const occurredAt = notification.eventTimeMillis
    ? new Date(Number(notification.eventTimeMillis))
    : input.now;

  if (notification.testNotification) {
    return {
      outcome: { result: "test_received", packageName: notification.packageName },
      transactionId: null,
      originalTransactionId: null,
    };
  }

  if (notification.voidedPurchaseNotification) {
    const voided = notification.voidedPurchaseNotification;
    const outcome = await applyGooglePlayReversal(input.db, {
      eventId: input.eventId,
      orderId: voided.orderId,
      reason: "google_play_voided",
      now: input.now,
    });
    return {
      outcome,
      transactionId: voided.orderId,
      originalTransactionId: voided.purchaseToken,
    };
  }

  if (notification.subscriptionNotification) {
    const subEvent = notification.subscriptionNotification;
    const action = classifyGooglePlaySubscriptionNotification(subEvent.notificationType);
    if (action === "ignore") {
      return {
        outcome: { result: "ignored", notificationType: subEvent.notificationType },
        transactionId: null,
        originalTransactionId: subEvent.purchaseToken,
      };
    }

    const sub = await input.client.getSubscriptionV2(subEvent.purchaseToken);
    if (input.mode === "live" && sub.isTestPurchase) {
      return {
        outcome: { result: "ignored", reason: "test_purchase_in_live_mode" },
        transactionId: sub.latestOrderId,
        originalTransactionId: subEvent.purchaseToken,
      };
    }

    if (action === "reversal") {
      const outcome = await applyGooglePlayReversal(input.db, {
        eventId: input.eventId,
        orderId: sub.latestOrderId,
        reason: "google_play_revoked",
        now: input.now,
      });
      return {
        outcome,
        transactionId: sub.latestOrderId,
        originalTransactionId: subEvent.purchaseToken,
      };
    }

    if (action === "subscription_ended") {
      const candidateKeys = sub.linkedPurchaseToken
        ? [
            googlePlayCustomerKey(subEvent.purchaseToken),
            googlePlayCustomerKey(sub.linkedPurchaseToken),
          ]
        : [googlePlayCustomerKey(subEvent.purchaseToken)];
      const updated = await input.db
        .update(referrals)
        .set({ subscriptionStatus: "expired", subscriptionEndedAt: occurredAt })
        .where(inArray(referrals.stripeCustomerId, candidateKeys))
        .returning({ id: referrals.id });
      return {
        outcome:
          updated.length > 0
            ? { result: "subscription_ended", referralId: updated[0]?.id }
            : { result: "skipped", reason: "customer_not_referred" },
        transactionId: sub.latestOrderId,
        originalTransactionId: subEvent.purchaseToken,
      };
    }

    // Earning: PURCHASED / RENEWED / RECOVERED
    const lineItem = sub.lineItems[0];
    const outcome = await input.db.transaction(async (tx) => {
      const { referral, decision } = await resolveGooglePlayReferral(tx, {
        purchaseToken: subEvent.purchaseToken,
        linkedPurchaseToken: sub.linkedPurchaseToken,
        obfuscatedExternalAccountId: sub.obfuscatedExternalAccountId,
        occurredAt,
        installCheckId: installCheckClickId(input.authSecret),
      });
      if (!referral) return { result: "unattributed", reason: decision };

      const money = lineItem?.recurringPrice;
      const currency = money?.currencyCode.trim().toLowerCase() ?? "";
      const amountMinor = money ? googlePlayMoneyToMinor(money) : 0;
      if (amountMinor <= 0 || !ISO_CURRENCY.test(currency)) {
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

      const productId =
        lineItem?.productId ?? subEvent.subscriptionId ?? "google_play_subscription";
      const plan = planEarning({
        payment: {
          paymentKey: googlePlayPaymentKey(sub.latestOrderId),
          currency,
          occurredAt,
          lineItems: [{ amount: amountMinor, taxAmount: 0, stripeProductId: productId }],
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
        stripeProductId: productId,
        amount: amountMinor,
        eligible: eligible.size === 0 || eligible.has(productId),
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

    if (outcome.result === "earned" && typeof outcome.entryId === "string") {
      await input.jobs.send(
        QUEUES.notification,
        { type: "commission_earned", entryId: outcome.entryId },
        { singletonKey: `earned:${outcome.entryId}` },
      );
    }

    return {
      outcome,
      transactionId: sub.latestOrderId,
      originalTransactionId: subEvent.purchaseToken,
    };
  }

  return {
    outcome: { result: "ignored", reason: "unsupported_notification" },
    transactionId: null,
    originalTransactionId: null,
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

/**
 * Inbound Pub/Sub Push webhook handler for Google Play Real-Time Developer Notifications (RTDN).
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

  const eventId = `gplay:${parsed.messageId}`;
  const eventType = eventTypeLabel(parsed);
  const environment = cfg.mode === "live" ? "Production" : "Sandbox";
  const inserted = await input.db
    .insert(billingProviderEvents)
    .values({
      id: eventId,
      provider: "google_play",
      eventType,
      environment,
      status: "received",
    })
    .onConflictDoNothing({ target: billingProviderEvents.id })
    .returning({ id: billingProviderEvents.id });

  if (inserted.length === 0) {
    return json({ received: true, duplicate: true, type: eventType });
  }

  const now = (input.now ?? (() => new Date()))();
  const client =
    input.client ??
    createGooglePlayClient({
      packageName: cfg.packageName,
      serviceAccount: cfg.serviceAccount,
      now: () => now,
    });

  try {
    const { outcome, transactionId, originalTransactionId } = await dispatchGooglePlayNotification({
      db: input.db,
      jobs: input.jobs,
      authSecret: input.env.AUTH_SECRET,
      eventId,
      mode: cfg.mode,
      client,
      parsed,
      now,
    });
    await input.db
      .update(billingProviderEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        transactionId,
        originalTransactionId,
        outcome,
        error: null,
        processedAt: now,
      })
      .where(eq(billingProviderEvents.id, eventId));
    return json({ received: true, duplicate: false, type: eventType, outcome });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.db
      .update(billingProviderEvents)
      .set({ status: "failed", error: message })
      .where(eq(billingProviderEvents.id, eventId));
    throw error;
  }
}
