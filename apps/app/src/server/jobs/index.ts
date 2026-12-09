import { isPayoutDay } from "@betterrewards/core";
import { and, eq, lt } from "drizzle-orm";
import type { Database } from "../db/index";
import { settings, stripeEvents } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { pruneRateLimits } from "../rate-limit";
import { installCheckClickId } from "../services/install";
import { refreshExchangeRates } from "../services/exchange-rates";
import { syncAppStoreListing } from "../services/store-info";
import { approveDue } from "../services/ledger";
import { syncAppleNotificationHistory } from "../billing/providers/apple-iap/process";
import { syncGooglePlayReconciliation } from "../billing/providers/google-play/process";
import { syncSubmittedPayouts } from "../payout-providers/service";
import { createPayoutBatch, queueMissingMethodEmails } from "../services/payouts";
import { deliverDueWebhooks } from "../services/webhooks";
import type { StripeGateway } from "../billing/providers/stripe/gateway";
import { processStripeEvent } from "../billing/providers/stripe/process";
import type { Mailer } from "../email/mailer";
import {
  type CapabilitiesEnv,
  type NetworkConfig,
  pruneNetworkNonces,
  reportToNetwork,
  resolveNetworkConfig,
  syncNetwork,
} from "../services/network";
import { sendNotification } from "../services/notifications";
import { queueProgramEndedEmails, sweepPrograms } from "../services/program-lifecycle";
import { enqueueStoreOfferSync, syncProgramStoreOffers } from "../services/store-offers";
import {
  resolveStoreClients,
  type StoreClients,
  storeClientsEnvFromProcess,
} from "../billing/store-clients";
import type { StripeAccount } from "../billing/providers/stripe/account";
import type { JobHandlers } from "./tick";

// Job handlers, run by apps/worker in Docker and by the cron tick on Cloudflare. Kept here so
// they share the app's services and schema.

export type JobDeps = {
  db: Database;
  gateway: StripeGateway | null;
  /** Coupon and promotion code writes. Null without STRIPE_API_KEY. */
  account: StripeAccount | null;
  jobs: JobSender;
  authSecret: string;
  fetch: typeof fetch;
  now: () => Date;
  /** Null unless NETWORK_PRIVATE_KEY is set. */
  network: NetworkConfig | null;
  /** Null when the worker has no SMTP settings: notifications are then skipped. */
  mailer: Mailer | null;
  appUrl: string | null;
  /** Optional provider env for reporting accurate instance capabilities to betterrewards.network. */
  env?: CapabilitiesEnv;
  /** Store APIs for the offer sync; resolved from the provider configs when absent (tests inject fakes). */
  storeClients?: StoreClients;
};

export async function runStripeEventJob(deps: JobDeps, eventId: string) {
  const outcome = await processStripeEvent(
    {
      db: deps.db,
      gateway: deps.gateway,
      now: deps.now,
      installCheckClickId: installCheckClickId(deps.authSecret),
    },
    eventId,
  );
  if (outcome.result === "earned" && typeof outcome.entryId === "string") {
    await deps.jobs.send(
      QUEUES.notification,
      { type: "commission_earned", entryId: outcome.entryId },
      { singletonKey: `earned:${outcome.entryId}` },
    );
  }
  if (outcome.result === "reversed" && typeof outcome.entryId === "string") {
    const [event] = await deps.db
      .select({ type: stripeEvents.type })
      .from(stripeEvents)
      .where(eq(stripeEvents.id, eventId));
    await deps.jobs.send(
      QUEUES.notification,
      {
        type: "commission_reversed",
        entryId: outcome.entryId,
        reason: event?.type.startsWith("charge.dispute") ? "dispute" : "refund",
      },
      { singletonKey: `reversed:${outcome.entryId}` },
    );
  }
  return outcome;
}

export async function runApproveDueJob(deps: JobDeps) {
  const approved = await approveDue(deps.db, deps.now());
  const perPartner = new Map<string, number>();
  for (const entry of approved) {
    perPartner.set(entry.partnerId, (perPartner.get(entry.partnerId) ?? 0) + 1);
  }
  for (const [partnerId, count] of perPartner) {
    await deps.jobs.send(QUEUES.notification, { type: "commissions_approved", partnerId, count });
  }
  return { approved: approved.length };
}

/** Scheduled batch creation (PAYOUT_BATCH_CRON). Paying and marking paid stay manual. */
export async function runPayoutBatchJob(deps: JobDeps) {
  return { batchId: await createPayoutBatch(deps.db, { actorUserId: null, now: deps.now() }) };
}

/** Daily: on the owner's payout day, prepares the batch and tells them. Paying stays manual. */
export async function runPayoutScheduleJob(deps: JobDeps) {
  const now = deps.now();
  const [config] = await deps.db.select({ payoutDay: settings.payoutDay }).from(settings);
  if (!isPayoutDay(config?.payoutDay ?? null, now)) return { batchId: null };
  const batchId = await createPayoutBatch(deps.db, { actorUserId: null, now });
  if (batchId) {
    await deps.jobs.send(
      QUEUES.notification,
      { type: "payout_batch_ready", batchId },
      { singletonKey: `batch-ready:${batchId}` },
    );
  }
  await queueMissingMethodEmails(deps.db, deps.jobs, now);
  return { batchId };
}

/** Polls submitted PayPal / Wise payouts to reconcile async terminal states. */
export async function runPayoutSyncJob(deps: JobDeps) {
  return syncSubmittedPayouts({
    db: deps.db,
    env: {
      AUTH_SECRET: deps.authSecret,
      PREVIOUS_AUTH_SECRET: undefined,
      PAYPAL_CLIENT_ID: process.env.PAYPAL_CLIENT_ID || undefined,
      PAYPAL_CLIENT_SECRET: process.env.PAYPAL_CLIENT_SECRET || undefined,
      PAYPAL_WEBHOOK_ID: process.env.PAYPAL_WEBHOOK_ID || undefined,
      PAYPAL_MODE:
        process.env.PAYPAL_MODE === "live" || process.env.PAYPAL_MODE === "sandbox"
          ? process.env.PAYPAL_MODE
          : undefined,
      WISE_API_TOKEN: process.env.WISE_API_TOKEN || undefined,
      WISE_PROFILE_ID: process.env.WISE_PROFILE_ID || undefined,
      WISE_SCA_PRIVATE_KEY: process.env.WISE_SCA_PRIVATE_KEY || undefined,
      WISE_SOURCE_CURRENCY: process.env.WISE_SOURCE_CURRENCY || undefined,
      WISE_MODE:
        process.env.WISE_MODE === "live" || process.env.WISE_MODE === "sandbox"
          ? process.env.WISE_MODE
          : undefined,
    },
    jobs: deps.jobs,
    fetch: deps.fetch,
    now: deps.now,
  });
}

/** Reconciles Apple App Store Notification History (renewals, refunds, expirations) twice daily. */
export async function runAppleIapSyncJob(deps: JobDeps) {
  return syncAppleNotificationHistory({
    db: deps.db,
    env: {
      AUTH_SECRET: deps.authSecret,
      PREVIOUS_AUTH_SECRET: undefined,
      APPLE_IAP_KEY_ID: process.env.APPLE_IAP_KEY_ID || undefined,
      APPLE_IAP_ISSUER_ID: process.env.APPLE_IAP_ISSUER_ID || undefined,
      APPLE_IAP_BUNDLE_ID: process.env.APPLE_IAP_BUNDLE_ID || undefined,
      APPLE_IAP_PRIVATE_KEY: process.env.APPLE_IAP_PRIVATE_KEY || undefined,
      APPLE_IAP_MODE:
        process.env.APPLE_IAP_MODE === "live" || process.env.APPLE_IAP_MODE === "sandbox"
          ? process.env.APPLE_IAP_MODE
          : undefined,
    },
    jobs: deps.jobs,
    fetch: deps.fetch,
    now: deps.now,
  });
}

/** Refreshes the display currency's reference rates daily; nothing is fetched until one is chosen. */
export async function runExchangeRatesJob(deps: JobDeps) {
  const [row] = await deps.db.select({ currency: settings.displayCurrency }).from(settings);
  if (!row?.currency) return { skipped: true, reason: "no_display_currency" };
  return refreshExchangeRates(deps.db, deps.fetch);
}

/** Daily: the app's App Store listing, for the app link page. */
export async function runStoreInfoSyncJob(deps: JobDeps) {
  const { listing, error } = await syncAppStoreListing(deps);
  return { listed: Boolean(listing), error: error?.code ?? null };
}

/** Reconciles Google Play voided purchases and due subscription renewals twice daily. */
export async function runGooglePlaySyncJob(deps: JobDeps) {
  return syncGooglePlayReconciliation({
    db: deps.db,
    env: {
      AUTH_SECRET: deps.authSecret,
      PREVIOUS_AUTH_SECRET: undefined,
      GOOGLE_PLAY_PACKAGE_NAME: process.env.GOOGLE_PLAY_PACKAGE_NAME || undefined,
      GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || undefined,
      GOOGLE_PLAY_WEBHOOK_TOKEN: process.env.GOOGLE_PLAY_WEBHOOK_TOKEN || undefined,
      GOOGLE_PLAY_MODE:
        process.env.GOOGLE_PLAY_MODE === "live" || process.env.GOOGLE_PLAY_MODE === "sandbox"
          ? process.env.GOOGLE_PLAY_MODE
          : undefined,
    },
    jobs: deps.jobs,
    now: deps.now,
  });
}

/** Delivers due outbound webhooks (e.g. `payout.confirmed` after a payout is marked paid). */
export async function runWebhookDeliveryJob(deps: JobDeps) {
  return deliverDueWebhooks(deps.db, {
    authSecret: deps.authSecret,
    now: deps.now,
    fetch: deps.fetch,
  });
}

/**
 * Re-enqueues Stripe events that were recorded but never picked up (e.g. the enqueue failed).
 * Failed events are retried by pg-boss and then left for a manual retry from the admin UI.
 */
export async function runMaintenanceJob(deps: JobDeps) {
  const stale = await deps.db
    .select({ id: stripeEvents.id })
    .from(stripeEvents)
    .where(
      and(
        eq(stripeEvents.status, "received"),
        lt(stripeEvents.receivedAt, new Date(deps.now().getTime() - 5 * 60 * 1000)),
      ),
    )
    .limit(100);
  for (const event of stale) {
    await deps.jobs.send(QUEUES.stripeEvent, { eventId: event.id }, { singletonKey: event.id });
  }
  await pruneRateLimits(deps.db, deps.now());
  await pruneNetworkNonces(deps.db, deps.now());
  return { requeued: stale.length };
}

async function activeNetworkConfig(deps: JobDeps): Promise<NetworkConfig | null> {
  if (deps.network) return deps.network;
  if (!deps.appUrl) return null;
  return resolveNetworkConfig(deps.db, {
    APP_URL: deps.appUrl,
    AUTH_SECRET: deps.authSecret,
  });
}

/** Network sync round; does nothing unless the instance is connected. */
export async function runNetworkSyncJob(deps: JobDeps) {
  const config = await activeNetworkConfig(deps);
  const result = await syncNetwork(deps.db, config, {
    fetch: deps.fetch,
    now: deps.now,
    authSecret: deps.authSecret,
    env: deps.env,
  });
  if (!result.skipped && result.received > 0) {
    await deps.jobs.send(QUEUES.notification, {
      type: "network_applications",
      count: result.received,
    });
  }
  return result;
}

/** Closes programs past their end date. */
export async function runProgramSweepJob(deps: JobDeps) {
  const result = await sweepPrograms(deps.db, deps.account, deps.now());
  for (const programId of result.endedProgramIds) {
    await queueProgramEndedEmails(deps.db, deps.jobs, programId);
    // Their store offers come down too.
    await enqueueStoreOfferSync(deps.db, deps.jobs, programId);
  }
  return result;
}

/** Mirrors one program's customer discount into the App Store and Google Play. */
export async function runStoreOfferSyncJob(deps: JobDeps, data: unknown) {
  const programId =
    typeof data === "object" && data !== null && "programId" in data ? data.programId : null;
  if (typeof programId !== "string") throw new Error("store-offer-sync job without a programId");
  const clients =
    deps.storeClients ??
    (await resolveStoreClients(deps.db, storeClientsEnvFromProcess(deps.authSecret), {
      fetch: deps.fetch,
      now: deps.now,
    }));
  const results = await syncProgramStoreOffers({ db: deps.db, clients, now: deps.now }, programId);
  return { offers: results.length, failed: results.filter((r) => r.status === "failed").length };
}

/** Sends one queued notification email. */
export async function runNotificationJob(deps: JobDeps, data: unknown) {
  if (!deps.mailer || !deps.appUrl) {
    console.warn("[jobs] notification skipped: configure email (EMAIL_FROM) and APP_URL");
    return { sent: 0 };
  }
  return {
    sent: await sendNotification({ db: deps.db, mailer: deps.mailer, appUrl: deps.appUrl }, data),
  };
}

export async function runNetworkReportJob(deps: JobDeps) {
  const config = await activeNetworkConfig(deps);
  return reportToNetwork(deps.db, config, {
    fetch: deps.fetch,
    now: deps.now,
    authSecret: deps.authSecret,
  });
}

function stripeEventId(data: unknown): string {
  if (typeof data === "object" && data !== null && "eventId" in data) {
    const { eventId } = data;
    if (typeof eventId === "string") return eventId;
  }
  throw new Error("stripe-event job without an eventId");
}

/** Which handler runs each queue's jobs. */
export function createJobHandlers(deps: JobDeps): JobHandlers {
  return {
    [QUEUES.stripeEvent]: (data) => runStripeEventJob(deps, stripeEventId(data)),
    [QUEUES.approveDue]: () => runApproveDueJob(deps),
    [QUEUES.payoutBatch]: () => runPayoutBatchJob(deps),
    [QUEUES.payoutSchedule]: () => runPayoutScheduleJob(deps),
    [QUEUES.payoutSync]: () => runPayoutSyncJob(deps),
    [QUEUES.appleIapSync]: () => runAppleIapSyncJob(deps),
    [QUEUES.googlePlaySync]: () => runGooglePlaySyncJob(deps),
    [QUEUES.exchangeRates]: () => runExchangeRatesJob(deps),
    [QUEUES.storeInfoSync]: () => runStoreInfoSyncJob(deps),
    [QUEUES.webhookDelivery]: () => runWebhookDeliveryJob(deps),
    [QUEUES.maintenance]: () => runMaintenanceJob(deps),
    [QUEUES.programSweep]: () => runProgramSweepJob(deps),
    [QUEUES.storeOfferSync]: (data) => runStoreOfferSyncJob(deps, data),
    [QUEUES.networkSync]: () => runNetworkSyncJob(deps),
    [QUEUES.networkReport]: () => runNetworkReportJob(deps),
    [QUEUES.notification]: (data) => runNotificationJob(deps, data),
  };
}

export { jobSchedules, scheduleEnvSchema, scheduleEnvShape, type JobSchedule } from "./schedules";
export { runTick, TICK_QUEUE_ORDER, type JobHandlers, type TickResult } from "./tick";
