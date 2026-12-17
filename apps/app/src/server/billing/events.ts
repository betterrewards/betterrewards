import type { BillingProvider } from "@betterrewards/protocol";
import { desc, eq, max } from "drizzle-orm";
import type { Database } from "../db/index";
import { billingEvents } from "../db/schema/index";

/** One inbound billing event as the setup pages list it. */
export type BillingEventSummary = {
  id: string;
  provider: BillingProvider;
  eventType: string;
  environment: string;
  transactionId: string | null;
  status: "received" | "processed" | "ignored" | "failed";
  result: string | null;
  reason: string | null;
  error: string | null;
  receivedAt: Date;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** When the latest inbound event of a provider arrived, or null when none has. */
export async function latestBillingEventAt(
  db: Database,
  provider: BillingProvider,
): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(billingEvents.receivedAt) })
    .from(billingEvents)
    .where(eq(billingEvents.provider, provider));
  return row?.at ?? null;
}

/** A provider's recent events from the shared log, newest first. */
export async function listBillingEvents(
  db: Database,
  provider: BillingProvider,
  limit = 50,
): Promise<BillingEventSummary[]> {
  const rows = await db
    .select({
      id: billingEvents.id,
      provider: billingEvents.provider,
      eventType: billingEvents.eventType,
      environment: billingEvents.environment,
      transactionId: billingEvents.transactionId,
      status: billingEvents.status,
      outcome: billingEvents.outcome,
      error: billingEvents.error,
      receivedAt: billingEvents.receivedAt,
    })
    .from(billingEvents)
    .where(eq(billingEvents.provider, provider))
    .orderBy(desc(billingEvents.receivedAt))
    .limit(limit);
  return rows.map(({ outcome, ...row }) => {
    const decided = isRecord(outcome) ? outcome : null;
    return {
      ...row,
      result: typeof decided?.result === "string" ? decided.result : null,
      reason: typeof decided?.reason === "string" ? decided.reason : null,
    };
  });
}
