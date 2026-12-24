import { and, eq, inArray, sql } from "drizzle-orm";
import {
  API_PAYOUT_PROVIDERS,
  type ApiPayoutProvider,
  channelPays,
  isApiPayoutProvider,
  payoutChannel,
} from "../../lib/payout-channels";
import type { Database } from "../db/index";
import { partners, payoutProviderEvents, payouts, programs, settings } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "../services/audit";
import { notFound, ServiceError } from "../services/errors";
import { payeeDetailsByUser, unpaidDestinationChanges } from "../services/payees";
import { markPayoutFailed, markPayoutPaid } from "../services/payouts";
import { type PayoutProviderEnv, payoutProvider } from "./registry";
import type {
  PayoutProviderClient,
  ProviderConnectionTestResult,
  ResolvedPayoutInstruction,
} from "./types";

export type ProviderServiceDeps = {
  db: Database;
  env: PayoutProviderEnv;
  jobs: JobSender;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Optional factory override for tests. */
  clientFactory?: (provider: ApiPayoutProvider) => Promise<PayoutProviderClient>;
};

export async function createPayoutProviderClient(
  deps: Pick<ProviderServiceDeps, "db" | "env" | "fetch" | "clientFactory">,
  provider: ApiPayoutProvider,
  options?: { allowDisabled?: boolean },
): Promise<PayoutProviderClient> {
  if (deps.clientFactory) return deps.clientFactory(provider);
  const { enabled, client } = await payoutProvider(provider).open(deps);
  if (!options?.allowDisabled && !enabled) {
    throw new ServiceError(
      "provider_disabled",
      `${payoutChannel(provider).label} payouts are not enabled`,
      400,
    );
  }
  return client;
}

export async function testPayoutProviderConnection(
  deps: Pick<ProviderServiceDeps, "db" | "env" | "fetch" | "clientFactory">,
  provider: ApiPayoutProvider,
): Promise<ProviderConnectionTestResult> {
  const client = await createPayoutProviderClient(deps, provider, { allowDisabled: true });
  return client.testConnection();
}

export type ExecuteProviderPayoutSummary = {
  provider: ApiPayoutProvider;
  submitted: number;
  rejected: number;
  uncertain: number;
  results: {
    payoutId: string;
    outcome: "submitted" | "rejected" | "uncertain";
    providerPayoutId?: string | null;
    providerBatchId?: string | null;
    error?: string | null;
  }[];
};

/**
 * Sends eligible pending payouts in a batch through PayPal or Wise.
 * Safety invariant: rows are locked `FOR UPDATE` and moved to `submitted` with a deterministic
 * idempotency key BEFORE calling the external API. Only deterministic pre-creation rejections
 * revert to `pending`; network/5xx errors remain `submitted` for reconciliation via sync.
 */
export async function executeBatchViaProvider(
  deps: ProviderServiceDeps,
  input: {
    batchId: string;
    provider: ApiPayoutProvider;
    payoutIds?: readonly string[];
    /**
     * Payouts the owner agreed to send to an account that is new since the partner was last paid,
     * with the change they saw. Without it nothing is sent, so a later change is asked about too.
     */
    confirmedChanges?: readonly { payoutId: string; changedAt: Date }[];
    actorUserId: string;
    now?: Date;
  },
): Promise<ExecuteProviderPayoutSummary> {
  const now = input.now ?? (deps.now ? deps.now() : new Date());
  const client = await createPayoutProviderClient(deps, input.provider);

  // Resolve payout + partner + decrypted payee details.
  const rows = await deps.db
    .select({
      payoutId: payouts.id,
      batchId: payouts.batchId,
      status: payouts.status,
      currency: payouts.currency,
      amount: payouts.amount,
      partnerId: payouts.partnerId,
      userId: partners.userId,
      partnerName: partners.name,
      partnerEmail: partners.email,
      programName: programs.name,
    })
    .from(payouts)
    .innerJoin(partners, eq(partners.id, payouts.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        eq(payouts.batchId, input.batchId),
        eq(payouts.status, "pending"),
        ...(input.payoutIds?.length ? [inArray(payouts.id, [...input.payoutIds])] : []),
      ),
    );

  if (rows.length === 0) {
    return { provider: input.provider, submitted: 0, rejected: 0, uncertain: 0, results: [] };
  }

  const [[config], payees] = await Promise.all([
    deps.db.select({ businessName: settings.businessName }).from(settings),
    payeeDetailsByUser(
      deps.db,
      [deps.env.AUTH_SECRET, deps.env.PREVIOUS_AUTH_SECRET],
      rows.flatMap((row) => (row.userId ? [row.userId] : [])),
    ),
  ]);

  const changes = await unpaidDestinationChanges(deps.db, [...payees.keys()]);
  const confirmed = new Map(
    input.confirmedChanges?.map((change) => [change.payoutId, change.changedAt.getTime()]),
  );
  const unconfirmed: string[] = [];

  const candidates: ResolvedPayoutInstruction[] = [];
  for (const row of rows) {
    const payee = row.userId ? payees.get(row.userId) : undefined;
    if (!payee || !payee.details) continue;
    if (!channelPays(input.provider, payee.method)) continue;
    if (
      row.userId &&
      changes.has(row.userId) &&
      confirmed.get(row.payoutId) !== payee.destinationChangedAt?.getTime()
    ) {
      unconfirmed.push(row.partnerName);
    }
    candidates.push({
      payoutId: row.payoutId,
      batchId: row.batchId,
      idempotencyKey: `${input.provider}:${row.payoutId}`,
      partnerId: row.partnerId,
      partnerName: row.partnerName,
      partnerEmail: row.partnerEmail,
      programName: row.programName,
      businessName: config?.businessName ?? "",
      currency: row.currency,
      amount: row.amount,
      payeeMethod: payee.method,
      payeeDetails: payee.details,
      structured: payee.structured,
      legalName: payee.legalName,
    });
  }

  if (candidates.length === 0) {
    throw new ServiceError(
      "no_eligible_payouts",
      `No pending payouts in this batch match ${input.provider}`,
      400,
    );
  }

  if (unconfirmed.length > 0) {
    throw new ServiceError(
      "payout_method_changed",
      `${[...new Set(unconfirmed)].join(", ")} changed payout method since the last payout. Reload the page, check with them, and confirm.`,
      409,
    );
  }

  // Transaction 1: atomically claim pending rows into `submitted` before any network call.
  const claimedIds = await deps.db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: payouts.id, status: payouts.status })
      .from(payouts)
      .where(
        inArray(
          payouts.id,
          candidates.map((c) => c.payoutId),
        ),
      )
      .for("update");
    const stillPending = new Set(locked.filter((r) => r.status === "pending").map((r) => r.id));
    const claimed: ResolvedPayoutInstruction[] = [];
    for (const item of candidates) {
      if (!stillPending.has(item.payoutId)) continue;
      await tx
        .update(payouts)
        .set({
          status: "submitted",
          provider: input.provider,
          idempotencyKey: item.idempotencyKey,
          submittedAt: now,
          submittedByUserId: input.actorUserId,
          error: null,
        })
        .where(eq(payouts.id, item.payoutId));
      await recordAudit(tx, {
        type: "payout.submitted",
        actorUserId: input.actorUserId,
        subjectType: "payout",
        subjectId: item.payoutId,
        data: { provider: input.provider, batchId: input.batchId },
      });
      claimed.push(item);
    }
    return claimed;
  });

  if (claimedIds.length === 0) {
    return { provider: input.provider, submitted: 0, rejected: 0, uncertain: 0, results: [] };
  }

  // External API call outside DB transaction.
  const outcomes = await client.submitPayouts(claimedIds);
  const summary: ExecuteProviderPayoutSummary = {
    provider: input.provider,
    submitted: 0,
    rejected: 0,
    uncertain: 0,
    results: [],
  };

  for (const outcome of outcomes) {
    if (outcome.outcome === "submitted") {
      summary.submitted += 1;
      await deps.db
        .update(payouts)
        .set({
          providerPayoutId: outcome.providerPayoutId,
          providerBatchId: outcome.providerBatchId,
          providerStatus: outcome.providerStatus,
          lastSyncedAt: now,
          error: null,
        })
        .where(eq(payouts.id, outcome.payoutId));
      summary.results.push({
        payoutId: outcome.payoutId,
        outcome: "submitted",
        providerPayoutId: outcome.providerPayoutId,
        providerBatchId: outcome.providerBatchId,
      });
    } else if (outcome.outcome === "rejected") {
      summary.rejected += 1;
      // Safe pre-creation rejection: return to pending so owner can fix details/balance and retry.
      await deps.db
        .update(payouts)
        .set({
          status: "pending",
          provider: "manual",
          idempotencyKey: null,
          providerPayoutId: null,
          providerBatchId: null,
          providerStatus: null,
          submittedAt: null,
          submittedByUserId: null,
          error: outcome.error.slice(0, 1000),
        })
        .where(and(eq(payouts.id, outcome.payoutId), eq(payouts.status, "submitted")));
      await recordAudit(deps.db, {
        type: "payout.submit_rejected",
        actorUserId: input.actorUserId,
        subjectType: "payout",
        subjectId: outcome.payoutId,
        data: { provider: input.provider, error: outcome.error },
      });
      summary.results.push({
        payoutId: outcome.payoutId,
        outcome: "rejected",
        error: outcome.error,
      });
    } else {
      summary.uncertain += 1;
      // Uncertain state (network/5xx or post-transfer error): KEEP `submitted` to avoid double-pay!
      await deps.db
        .update(payouts)
        .set({
          ...(outcome.providerPayoutId ? { providerPayoutId: outcome.providerPayoutId } : {}),
          ...(outcome.providerBatchId ? { providerBatchId: outcome.providerBatchId } : {}),
          ...(outcome.providerStatus ? { providerStatus: outcome.providerStatus } : {}),
          lastSyncedAt: now,
          error: outcome.error.slice(0, 1000),
        })
        .where(eq(payouts.id, outcome.payoutId));
      await recordAudit(deps.db, {
        type: "payout.submit_uncertain",
        actorUserId: input.actorUserId,
        subjectType: "payout",
        subjectId: outcome.payoutId,
        data: {
          provider: input.provider,
          providerPayoutId: outcome.providerPayoutId ?? null,
          error: outcome.error,
        },
      });
      summary.results.push({
        payoutId: outcome.payoutId,
        outcome: "uncertain",
        providerPayoutId: outcome.providerPayoutId ?? null,
        error: outcome.error,
      });
    }
  }

  return summary;
}

async function applyTerminalTransition(
  deps: Pick<ProviderServiceDeps, "db" | "jobs">,
  payoutId: string,
  transition:
    | {
        kind: "paid";
        reference: string | null;
        providerStatus: string;
        providerPayoutId?: string | null;
      }
    | { kind: "failed"; error: string; providerStatus: string; providerPayoutId?: string | null }
    | { kind: "submitted"; providerStatus: string | null; providerPayoutId?: string | null },
  now: Date,
): Promise<"paid" | "failed" | "submitted"> {
  if (transition.kind === "paid") {
    await deps.db
      .update(payouts)
      .set({
        ...(transition.providerPayoutId ? { providerPayoutId: transition.providerPayoutId } : {}),
        providerStatus: transition.providerStatus,
        lastSyncedAt: now,
        error: null,
      })
      .where(eq(payouts.id, payoutId));
    const newlyPaid = await markPayoutPaid(deps.db, payoutId, {
      reference: transition.reference,
      actorUserId: null,
      now,
    });
    if (newlyPaid) {
      await deps.jobs.send(QUEUES.webhookDelivery, {});
      await deps.jobs.send(
        QUEUES.notification,
        { type: "payout_paid", payoutId },
        { singletonKey: `paid:${payoutId}` },
      );
    }
    return "paid";
  }

  if (transition.kind === "failed") {
    await deps.db
      .update(payouts)
      .set({
        ...(transition.providerPayoutId ? { providerPayoutId: transition.providerPayoutId } : {}),
        providerStatus: transition.providerStatus,
        lastSyncedAt: now,
      })
      .where(eq(payouts.id, payoutId));
    const [current] = await deps.db
      .select({ status: payouts.status })
      .from(payouts)
      .where(eq(payouts.id, payoutId));
    if (current && current.status !== "failed" && current.status !== "paid") {
      await markPayoutFailed(deps.db, payoutId, {
        error: transition.error,
        actorUserId: null,
        now,
      });
      await deps.jobs.send(
        QUEUES.notification,
        { type: "payout_failed", payoutId },
        { singletonKey: `payout-failed:${payoutId}` },
      );
    }
    return "failed";
  }

  await deps.db
    .update(payouts)
    .set({
      ...(transition.providerPayoutId ? { providerPayoutId: transition.providerPayoutId } : {}),
      ...(transition.providerStatus
        ? {
            providerStatus: transition.providerStatus,
            // The provider moved on, so what went wrong while submitting no longer holds.
            error: sql`case when ${payouts.providerStatus} is distinct from ${transition.providerStatus} then null else ${payouts.error} end`,
          }
        : {}),
      lastSyncedAt: now,
    })
    .where(eq(payouts.id, payoutId));
  return "submitted";
}

/**
 * Reconciles submitted API payouts (either one payout on demand or all submitted payouts in a
 * scheduled sync job). Acts as a webhook fallback and local-dev testing path.
 */
export async function syncSubmittedPayouts(
  deps: ProviderServiceDeps,
  options: { payoutId?: string; now?: Date } = {},
): Promise<{ checked: number; paid: number; failed: number; pending: number; errors: number }> {
  const now = options.now ?? (deps.now ? deps.now() : new Date());
  const rows = await deps.db
    .select({
      payoutId: payouts.id,
      provider: payouts.provider,
      status: payouts.status,
      providerPayoutId: payouts.providerPayoutId,
      providerBatchId: payouts.providerBatchId,
      providerStatus: payouts.providerStatus,
    })
    .from(payouts)
    .where(
      options.payoutId
        ? eq(payouts.id, options.payoutId)
        : and(
            eq(payouts.status, "submitted"),
            inArray(payouts.provider, [...API_PAYOUT_PROVIDERS]),
          ),
    );

  if (options.payoutId && rows.length === 0) throw notFound("Payout");

  const clients = new Map<ApiPayoutProvider, PayoutProviderClient>();
  const summary = { checked: 0, paid: 0, failed: 0, pending: 0, errors: 0 };

  for (const row of rows) {
    if (row.status !== "submitted") continue;
    if (!isApiPayoutProvider(row.provider)) continue;
    summary.checked += 1;
    try {
      let client = clients.get(row.provider);
      if (!client) {
        client = await createPayoutProviderClient(deps, row.provider, { allowDisabled: true });
        clients.set(row.provider, client);
      }
      const res = await client.syncPayout({
        payoutId: row.payoutId,
        provider: row.provider,
        providerPayoutId: row.providerPayoutId,
        providerBatchId: row.providerBatchId,
        providerStatus: row.providerStatus,
      });
      if (res.status === "paid") {
        await applyTerminalTransition(
          deps,
          row.payoutId,
          {
            kind: "paid",
            reference: res.reference,
            providerStatus: res.providerStatus,
            providerPayoutId: res.providerPayoutId,
          },
          now,
        );
        summary.paid += 1;
      } else if (res.status === "failed") {
        await applyTerminalTransition(
          deps,
          row.payoutId,
          {
            kind: "failed",
            error: res.error,
            providerStatus: res.providerStatus,
            providerPayoutId: res.providerPayoutId,
          },
          now,
        );
        summary.failed += 1;
      } else {
        await applyTerminalTransition(
          deps,
          row.payoutId,
          {
            kind: "submitted",
            providerStatus: res.providerStatus,
            providerPayoutId: res.providerPayoutId,
          },
          now,
        );
        summary.pending += 1;
      }
    } catch (error) {
      summary.errors += 1;
      console.warn(`[payout-sync] failed to sync ${row.provider} payout ${row.payoutId}`, error);
    }
  }

  return summary;
}

/** Verifies and processes an inbound payout provider webhook with idempotency deduplication. */
export async function handleProviderWebhook(
  deps: ProviderServiceDeps,
  input: {
    provider: ApiPayoutProvider;
    request: Request;
    rawBody: string;
    now?: Date;
  },
): Promise<{ status: "processed" | "duplicate" | "ignored"; payoutId: string | null }> {
  const now = input.now ?? (deps.now ? deps.now() : new Date());
  const client = await createPayoutProviderClient(deps, input.provider, {
    allowDisabled: true,
  });
  const verified = await client.verifyWebhook(input.request, input.rawBody);

  // Deduplicate event id
  const inserted = await deps.db
    .insert(payoutProviderEvents)
    .values({
      id: verified.eventId,
      provider: input.provider,
      eventType: verified.eventType,
      status: "received",
      payload: verified.rawPayload,
    })
    .onConflictDoNothing({ target: [payoutProviderEvents.id, payoutProviderEvents.tenantId] })
    .returning({ id: payoutProviderEvents.id });

  if (inserted.length === 0) {
    return { status: "duplicate", payoutId: verified.payoutId };
  }

  // Locate matching payout row
  let targetPayoutId: string | null = null;
  if (verified.payoutId) {
    const [row] = await deps.db
      .select({ id: payouts.id })
      .from(payouts)
      .where(eq(payouts.id, verified.payoutId));
    targetPayoutId = row?.id ?? null;
  }
  if (!targetPayoutId && verified.providerPayoutId) {
    const [row] = await deps.db
      .select({ id: payouts.id })
      .from(payouts)
      .where(
        and(
          eq(payouts.provider, input.provider),
          eq(payouts.providerPayoutId, verified.providerPayoutId),
        ),
      );
    targetPayoutId = row?.id ?? null;
  }

  if (!targetPayoutId || verified.transition.kind === "ignore") {
    await deps.db
      .update(payoutProviderEvents)
      .set({ status: "ignored", payoutId: targetPayoutId, processedAt: now })
      .where(eq(payoutProviderEvents.id, verified.eventId));
    return { status: "ignored", payoutId: targetPayoutId };
  }

  try {
    await applyTerminalTransition(
      deps,
      targetPayoutId,
      {
        ...verified.transition,
        providerPayoutId: verified.providerPayoutId,
      },
      now,
    );
    await deps.db
      .update(payoutProviderEvents)
      .set({ status: "processed", payoutId: targetPayoutId, processedAt: now })
      .where(eq(payoutProviderEvents.id, verified.eventId));
    return { status: "processed", payoutId: targetPayoutId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.db
      .update(payoutProviderEvents)
      .set({ status: "failed", payoutId: targetPayoutId, error: message.slice(0, 1000) })
      .where(eq(payoutProviderEvents.id, verified.eventId));
    throw error;
  }
}
