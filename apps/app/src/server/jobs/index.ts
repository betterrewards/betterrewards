import { isPayoutDay } from "@betterrewards/core";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";
import { type JobSender, QUEUES, type QueueName } from "../queue";
import { pruneRateLimits } from "../rate-limit";
import { pruneExpiredSessions } from "../services/account";
import { refreshExchangeRates } from "../services/exchange-rates";
import { syncAppStoreListing } from "../services/store-info";
import { approveDue } from "../services/ledger";
import {
  billingConnectorForQueue,
  billingConnectors,
  promotionCodeIssuer,
  resolveStoreApis,
  sellsInApp,
} from "../billing/connectors";
import type { BillingJobDeps } from "../billing/connector";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import { ensurePromotionCode } from "../services/partners";
import { syncSubmittedPayouts } from "../payout-providers/service";
import { createPayoutBatch, queueMissingMethodEmails } from "../services/payouts";
import { deliverDueWebhooks, pruneFinishedWebhookDeliveries } from "../services/webhooks";
import type { Mailer } from "../email/mailer";
import type { CapabilitiesEnv } from "../services/instance-info";
import { PartlySentError, sendNotification } from "../services/notifications";
import { queueProgramEndedEmails, sweepPrograms } from "../services/program-lifecycle";
import { queueStartEmails } from "../services/start-emails";
import { enqueueStoreOfferSync, syncProgramStoreOffers } from "../services/store-offers";
import { deliverWebhooksSoon } from "../services/change-events";
import { sweepRiskFlags } from "../services/risk";
import { resolveProviderEnv } from "../provider-env";
import type { StoreApis } from "../billing/store";
import type { JobHandlers } from "./tick";

// Job handlers, run by apps/worker in Docker and by the cron tick on Cloudflare. Kept here so
// they share the app's services and schema.

export type JobDeps = {
  db: Database;
  jobs: JobSender;
  authSecret: string;
  /** Still opens secrets sealed before an AUTH_SECRET rotation (chat webhook URLs). */
  previousAuthSecret?: string;
  fetch: typeof fetch;
  now: () => Date;
  /** ALLOW_PRIVATE_WEBHOOK_URLS: webhooks may go to http and private addresses. */
  allowPrivateWebhooks?: boolean;
  /** Null when the worker has no SMTP settings: notifications are then skipped. */
  mailer: Mailer | null;
  appUrl: string | null;
  /** False hides "Powered by" in notification emails (POWERED_BY=false). */
  poweredBy?: boolean;
  /** TRACKING_DOMAIN, where set: partners' short links in emails use it. */
  trackingDomain?: string;
  /** Provider credentials from the environment, for the jobs that call a provider. */
  env?: CapabilitiesEnv;
  /** Store APIs for the offer sync; resolved from the provider configs when absent (tests inject fakes). */
  storeApis?: StoreApis;
  /** Coupon and promotion code writes; resolved from the billing connectors when absent. */
  promotionCodes?: PromotionCodeIssuer | null;
};

/** What a billing connector's queue work runs with: the whole provider environment. */
function billingJobDeps(deps: JobDeps): BillingJobDeps<ReturnType<typeof resolveProviderEnv>> {
  return {
    db: deps.db,
    env: resolveProviderEnv(deps.authSecret, deps.env),
    jobs: deps.jobs,
    fetch: deps.fetch,
    now: deps.now,
  };
}

async function promotionCodes(deps: JobDeps): Promise<PromotionCodeIssuer | null> {
  if (deps.promotionCodes !== undefined) return deps.promotionCodes;
  return promotionCodeIssuer({ db: deps.db, env: resolveProviderEnv(deps.authSecret, deps.env) });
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
    env: resolveProviderEnv(deps.authSecret, deps.env),
    jobs: deps.jobs,
    fetch: deps.fetch,
    now: deps.now,
  });
}

/**
 * Runs a billing connector's queue work: its periodic reconciliation (App Store notification
 * history, Google Play voided purchases and renewals) or its event inbox (Stripe events).
 */
export async function runBillingQueueJob(deps: JobDeps, queue: QueueName, data: unknown) {
  const connector = billingConnectorForQueue(queue);
  if (connector?.inbox?.queue === queue) return connector.inbox.process(billingJobDeps(deps), data);
  if (connector?.sync?.queue === queue) return connector.sync.run(billingJobDeps(deps));
  throw new Error(`no billing connector works ${queue}`);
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

/**
 * Delivers due outbound webhooks (e.g. `payout.confirmed` after a payout is marked paid), and
 * queues itself again for when those that failed are due.
 */
export async function runWebhookDeliveryJob(deps: JobDeps) {
  const retries = new Set<number>();
  const result = await deliverDueWebhooks(deps.db, {
    authSecret: deps.authSecret,
    previousAuthSecret: deps.previousAuthSecret,
    appUrl: deps.appUrl,
    now: deps.now,
    fetch: deps.fetch,
    allowPrivate: deps.allowPrivateWebhooks ?? false,
    // Whole seconds, and one more: queues go by the database's clock, deliveries by ours.
    onRetry: (at) => retries.add(Math.ceil(at.getTime() / 1000) + 1),
  });
  for (const at of retries) {
    await deps.jobs.send(QUEUES.webhookDelivery, {}, { startAfter: new Date(at * 1000) });
  }
  return result;
}

/**
 * Re-enqueues billing events recorded but never picked up; prunes rate limits and expired
 * sessions.
 */
export async function runMaintenanceJob(deps: JobDeps) {
  let requeued = 0;
  for (const connector of billingConnectors()) {
    if (connector.inbox) requeued += await connector.inbox.requeueStale(billingJobDeps(deps));
  }
  await pruneRateLimits(deps.db, deps.now());
  await pruneExpiredSessions(deps.db, deps.now());
  const prunedWebhookDeliveries = await pruneFinishedWebhookDeliveries(deps.db, deps.now());
  return { requeued, prunedWebhookDeliveries };
}

/** Closes programs past their end date, then emails new partners who have not started. */
export async function runProgramSweepJob(deps: JobDeps) {
  const result = await sweepPrograms(deps.db, await promotionCodes(deps), deps.now());
  for (const programId of result.endedProgramIds) {
    await queueProgramEndedEmails(deps.db, deps.jobs, programId);
    // Their store offers come down too.
    await enqueueStoreOfferSync(deps.db, deps.jobs, programId);
  }
  const startEmails = await queueStartEmails(deps.db, deps.jobs, deps.now());
  return { ...result, startEmails };
}

/** Mirrors one program's customer discount into the App Store and Google Play. */
export async function runStoreOfferSyncJob(deps: JobDeps, data: unknown) {
  const programId =
    typeof data === "object" && data !== null && "programId" in data ? data.programId : null;
  if (typeof programId !== "string") throw new Error("store-offer-sync job without a programId");
  const apis =
    deps.storeApis ??
    (await resolveStoreApis(deps.db, resolveProviderEnv(deps.authSecret, deps.env), {
      fetch: deps.fetch,
      now: deps.now,
    }));
  const results = await syncProgramStoreOffers({ db: deps.db, apis, now: deps.now }, programId);
  return { offers: results.length, failed: results.filter((r) => r.status === "failed").length };
}

/**
 * Creates the promotion codes of freshly imported partners in the payment provider, one partner
 * at a time (a provider rate limit is no place for concurrency; the worker also runs this queue
 * one job at a time). A failure fails the job and pg-boss retries it; creating a code that
 * already exists is a no-op, so a retry is safe. Data: { partnerIds: string[] } (or one
 * { partnerId }).
 */
export async function runPromotionCodeJob(deps: JobDeps, data: unknown) {
  const partnerIds = promotionCodePartnerIds(data);
  const promotions = await promotionCodes(deps);
  if (!promotions) return { skipped: true, reason: "no_promotion_code_issuer" };
  let codes = 0;
  const failures: unknown[] = [];
  for (const partnerId of partnerIds) {
    // One partner whose code the provider refuses must not keep the others from theirs.
    try {
      if (await ensurePromotionCode(deps.db, promotions, partnerId, deps.now())) codes++;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} of ${partnerIds.length} promotion codes could not be created: ${String(failures[0])}`,
    );
  }
  return { codes };
}

function promotionCodePartnerIds(data: unknown): string[] {
  if (typeof data !== "object" || data === null) {
    throw new Error("promotion-code job without a partnerId");
  }
  const { partnerId, partnerIds } = data as { partnerId?: unknown; partnerIds?: unknown };
  if (Array.isArray(partnerIds)) {
    return partnerIds.filter((id): id is string => typeof id === "string" && id.length > 0);
  }
  if (typeof partnerId === "string" && partnerId.length > 0) return [partnerId];
  throw new Error("promotion-code job without a partnerId");
}

/** Recomputes risk hints; new or reopened ones go out as `partner.flagged` right away. */
export async function runRiskSweepJob(deps: JobDeps) {
  const result = await sweepRiskFlags({
    db: deps.db,
    authSecret: [deps.authSecret, deps.previousAuthSecret],
    now: deps.now(),
  });
  if (result.eventsQueued > 0) await deliverWebhooksSoon(deps.db, deps.jobs);
  return result;
}

/** Sends one queued notification email; those it did not reach get a job of their own. */
export async function runNotificationJob(deps: JobDeps, data: unknown) {
  if (!deps.mailer || !deps.appUrl) {
    console.warn("[jobs] notification skipped: configure email (EMAIL_FROM) and APP_URL");
    return { sent: 0 };
  }
  const notify = {
    db: deps.db,
    mailer: deps.mailer,
    appUrl: deps.appUrl,
    authSecret: deps.authSecret,
    poweredBy: deps.poweredBy,
    trackingDomain: deps.trackingDomain,
    sellsInApp: () => sellsInApp(deps.db, resolveProviderEnv(deps.authSecret, deps.env)),
  };
  try {
    return { sent: await sendNotification(notify, data) };
  } catch (error) {
    if (!(error instanceof PartlySentError)) throw error;
    // Retrying this job would send the others the same email again.
    console.error("[jobs] notification", error.message, error.cause);
    await deps.jobs.send(QUEUES.notification, { ...Object(data), only: error.missed });
    return { missed: error.missed.length };
  }
}

/** Which handler runs each queue's jobs. */
export function createJobHandlers(deps: JobDeps): JobHandlers {
  return {
    [QUEUES.stripeEvent]: (data) => runBillingQueueJob(deps, QUEUES.stripeEvent, data),
    [QUEUES.approveDue]: () => runApproveDueJob(deps),
    [QUEUES.payoutBatch]: () => runPayoutBatchJob(deps),
    [QUEUES.payoutSchedule]: () => runPayoutScheduleJob(deps),
    [QUEUES.payoutSync]: () => runPayoutSyncJob(deps),
    [QUEUES.appStoreSync]: (data) => runBillingQueueJob(deps, QUEUES.appStoreSync, data),
    [QUEUES.googlePlaySync]: (data) => runBillingQueueJob(deps, QUEUES.googlePlaySync, data),
    [QUEUES.exchangeRates]: () => runExchangeRatesJob(deps),
    [QUEUES.storeInfoSync]: () => runStoreInfoSyncJob(deps),
    [QUEUES.webhookDelivery]: () => runWebhookDeliveryJob(deps),
    [QUEUES.maintenance]: () => runMaintenanceJob(deps),
    [QUEUES.programSweep]: () => runProgramSweepJob(deps),
    [QUEUES.storeOfferSync]: (data) => runStoreOfferSyncJob(deps, data),
    [QUEUES.notification]: (data) => runNotificationJob(deps, data),
    [QUEUES.promotionCode]: (data) => runPromotionCodeJob(deps, data),
    [QUEUES.riskSweep]: () => runRiskSweepJob(deps),
  };
}

export { jobSchedules, scheduleEnvSchema, scheduleEnvShape, type JobSchedule } from "./schedules";
export {
  claimTickWindow,
  runTick,
  TICK_QUEUE_ORDER,
  type JobHandlers,
  type TickResult,
} from "./tick";
