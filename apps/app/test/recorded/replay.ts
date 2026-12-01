import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { Stripe } from "stripe";
import type { RevenueCatEnv } from "../../src/server/billing/revenuecat-config";
import { ingestRevenueCatWebhook } from "../../src/server/billing/revenuecat-process";
import type { Database } from "../../src/server/db/index";
import type { JobSender } from "../../src/server/queue";
import { installCheckClickId } from "../../src/server/services/install";
import { approveDue } from "../../src/server/services/ledger";
import { createStripeGateway } from "../../src/server/stripe/gateway";
import { ingestStripeWebhook } from "../../src/server/stripe/ingest";
import { processStripeEvent } from "../../src/server/stripe/process";

// Replays billing webhooks recorded from a real provider (scripts/e2e-stripe and
// scripts/e2e-revenuecat record them, see record.ts) through the real intake and processing,
// against the setup the live run had, and returns the resulting ledger. The live run's own
// ledger is the oracle: hand-written events only show the code matches our reading of the
// provider's docs, recorded ones show it matches what the provider sends.

export type Provider = "stripe" | "revenuecat";

/** One webhook delivery as the live instance received it. */
export type RecordedEvent = { receivedAt: string; body: string };

/** One Stripe API read made while processing, as the live API answered it. */
export type RecordedApiCall = { method: string; url: string; status: number; body: string };

/** A referral and its commissions, as compared between the live run and a replay. */
export type ReferralState = {
  customerKey: string;
  partnerEmail: string;
  clickId: string | null;
  subscriptionStatus: string | null;
  ended: boolean;
  /** "kind amount currency state [void reason] payment-key", sorted. */
  entries: string[];
};

export type RecordedFixture = {
  version: 1;
  provider: Provider;
  scenario: string;
  /** When the live run ended: approvals due by then had run. */
  endedAt: string;
  /** Partner emails whose referrals are compared. */
  partnerEmails: string[];
  /** Rows of the setup tables (programs, partners, codes, clicks…) at the end of the run. */
  setup: Record<string, Record<string, unknown>[]>;
  events: RecordedEvent[];
  stripeApi?: RecordedApiCall[];
  expected: ReferralState[];
};

/** Tables a replay needs, copied from the live run. Ledger, referrals and events are rebuilt. */
export const SETUP_TABLES = [
  "settings",
  "users",
  "programs",
  "program_eligible_products",
  "stripe_products",
  "stripe_prices",
  "partners",
  "partner_overrides",
  "referral_codes",
  "promotion_codes",
  "clicks",
  "mobile_attribution_tokens",
] as const;

/** Columns that hold credentials: never copied into a fixture. */
const SECRET_COLUMN = /encrypted|secret|password|token_hash|last4/i;

export const REPLAY_AUTH_SECRET = "replay-auth-secret-0123456789abcdef";
const STRIPE_WEBHOOK_SECRET = "whsec_replay_recorded_fixture";
const REVENUECAT_WEBHOOK_SECRET = "rc_replay_recorded_fixture";

export function loadFixture(path: string): RecordedFixture {
  const raw = readFileSync(path);
  const text = path.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  return JSON.parse(text) as RecordedFixture;
}

async function rows(db: Database, query: ReturnType<typeof sql>) {
  return (await db.execute(query)).rows;
}

/** The setup tables of a live database, without credentials. */
export async function snapshotSetup(db: Database): Promise<RecordedFixture["setup"]> {
  const setup: RecordedFixture["setup"] = {};
  for (const table of SETUP_TABLES) {
    const [result] = await rows(
      db,
      sql`select coalesce(json_agg(t), '[]'::json) as rows from ${sql.identifier(table)} t`,
    );
    setup[table] = ((result?.rows ?? []) as Record<string, unknown>[]).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => [
          column,
          SECRET_COLUMN.test(column) ? null : value,
        ]),
      ),
    );
  }
  return setup;
}

async function loadSetup(db: Database, setup: RecordedFixture["setup"]) {
  await db.transaction(async (tx) => {
    // Rows are inserted table by table; foreign keys hold in the source, so skip their checks.
    await tx.execute(sql`set local session_replication_role = replica`);
    for (const table of SETUP_TABLES) {
      const tableRows = setup[table] ?? [];
      if (tableRows.length === 0) continue;
      await tx.execute(sql`delete from ${sql.identifier(table)}`);
      await tx.execute(
        sql`insert into ${sql.identifier(table)} select * from json_populate_recordset(null::${sql.identifier(table)}, ${JSON.stringify(tableRows)}::json)`,
      );
    }
  });
}

/** The referrals of these partners and their commissions, comparable across databases. */
export async function snapshotLedger(
  db: Database,
  partnerEmails: readonly string[],
): Promise<ReferralState[]> {
  const referralRows = await rows(
    db,
    sql`select r.id, r.stripe_customer_id, p.email, r.click_id, r.subscription_status, r.subscription_ended_at is not null as ended
        from referrals r join partners p on p.id = r.partner_id
        where p.email in (${sql.join(
          partnerEmails.map((email) => sql`${email}`),
          sql`, `,
        )})
        order by r.stripe_customer_id`,
  );
  const states: ReferralState[] = [];
  for (const referral of referralRows) {
    const entries = await rows(
      db,
      sql`select kind || ' ' || amount || ' ' || currency || ' ' || state || coalesce(' ' || void_reason, '') || ' ' || coalesce(payment_key, '-') as entry
          from commission_entries where referral_id = ${referral.id as string}`,
    );
    states.push({
      customerKey: String(referral.stripe_customer_id),
      partnerEmail: String(referral.email),
      clickId: (referral.click_id as string | null) ?? null,
      subscriptionStatus: (referral.subscription_status as string | null) ?? null,
      ended: Boolean(referral.ended),
      entries: entries.map((row) => String(row.entry)).toSorted(),
    });
  }
  return states;
}

/**
 * A Stripe client whose HTTP calls are answered from the recorded calls (replay), or made to
 * the live API and recorded (record mode, with a real key).
 */
export function stripeApi(
  mode: { replay: RecordedApiCall[] } | { record: RecordedApiCall[]; apiKey: string },
): Stripe {
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${url.pathname}${url.search}`;
    if ("replay" in mode) {
      const call = mode.replay.find((item) => item.method === method && item.url === key);
      if (!call) throw new Error(`No recorded Stripe API answer for ${method} ${key}`);
      return new Response(call.body, {
        status: call.status,
        headers: { "content-type": "application/json" },
      });
    }
    const response = await fetch(input, init);
    const body = await response.text();
    if (!mode.record.some((item) => item.method === method && item.url === key)) {
      mode.record.push({ method, url: key, status: response.status, body });
    }
    return new Response(body, { status: response.status, headers: response.headers });
  };
  return new Stripe("replay" in mode ? "sk_test_replay_recorded_fixture" : mode.apiKey, {
    httpClient: Stripe.createFetchHttpClient(fetchFn),
    maxNetworkRetries: 0,
  });
}

export type Delivery = { index: number; receivedAt: Date };

export type ReplayResult = {
  ledger: ReferralState[];
  /** Deliveries still failing after every retry, with the last error. */
  failed: { index: number; error: string }[];
};

/**
 * Delivers the recorded events in the given order through the real intake and processing,
 * retrying failures as the queue (Stripe) or the provider's redelivery (RevenueCat) would, and
 * running the approval job at each delivery's time.
 */
export async function replay(
  db: Database,
  fixture: RecordedFixture,
  deliveries: readonly Delivery[],
  stripe: Stripe | null,
): Promise<ReplayResult> {
  await loadSetup(db, fixture.setup);
  const jobs: JobSender = { send: async () => {} };
  let now = new Date(0);
  const gateway = stripe ? createStripeGateway(stripe) : null;
  const verifier = new Stripe("sk_test_replay_recorded_fixture");
  const rcEnv: RevenueCatEnv = {
    AUTH_SECRET: REPLAY_AUTH_SECRET,
    PREVIOUS_AUTH_SECRET: undefined,
    REVENUECAT_WEBHOOK_SECRET,
    REVENUECAT_MODE: "sandbox",
  };

  /** Delivers one event; resolves to an error message when it must be retried. */
  const deliver = async (index: number): Promise<string | null> => {
    const event = fixture.events[index];
    if (!event) throw new Error(`no recorded event ${index}`);
    try {
      if (fixture.provider === "stripe") {
        const header = verifier.webhooks.generateTestHeaderString({
          payload: event.body,
          secret: STRIPE_WEBHOOK_SECRET,
        });
        const response = await ingestStripeWebhook({
          request: new Request("https://replay.example.com/api/stripe/webhook", {
            method: "POST",
            headers: { "stripe-signature": header, "content-type": "application/json" },
            body: event.body,
          }),
          stripe: verifier,
          webhookSecret: STRIPE_WEBHOOK_SECRET,
          db,
          jobs,
        });
        if (response.status >= 400) return `intake ${response.status}`;
        const { id } = JSON.parse(event.body) as { id: string };
        await processStripeEvent(
          {
            db,
            gateway,
            now: () => now,
            installCheckClickId: installCheckClickId(REPLAY_AUTH_SECRET),
          },
          id,
        );
        return null;
      }
      const response = await ingestRevenueCatWebhook({
        request: new Request("https://replay.example.com/api/webhooks/revenuecat", {
          method: "POST",
          headers: {
            authorization: `Bearer ${REVENUECAT_WEBHOOK_SECRET}`,
            "content-type": "application/json",
          },
          body: event.body,
        }),
        db,
        env: rcEnv,
        jobs,
        now: () => now,
      });
      return response.status >= 500 ? `webhook ${response.status}` : null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  const pending = new Map<number, string>();
  const retryPending = async () => {
    // Deleting the current entry while iterating a Map is safe.
    for (const index of pending.keys()) {
      const error = await deliver(index);
      if (error) pending.set(index, error);
      else pending.delete(index);
    }
  };
  for (const delivery of deliveries) {
    if (delivery.receivedAt > now) now = delivery.receivedAt;
    await approveDue(db, now);
    const error = await deliver(delivery.index);
    if (error) pending.set(delivery.index, error);
    else if (pending.size > 0) await retryPending();
  }
  for (let pass = 0; pass < 3 && pending.size > 0; pass++) await retryPending();
  const endedAt = new Date(fixture.endedAt);
  if (endedAt > now) now = endedAt;
  await approveDue(db, now);

  return {
    ledger: await snapshotLedger(db, fixture.partnerEmails),
    failed: [...pending].map(([index, error]) => ({ index, error })),
  };
}

/** The recorded order. */
export function inOrder(events: readonly RecordedEvent[]): Delivery[] {
  return events.map((event, index) => ({ index, receivedAt: new Date(event.receivedAt) }));
}

/** A small seeded generator, so a failing order can be reproduced from its seed. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

/**
 * Events a provider sends within `windowMs` of each other may reach the instance in any order
 * (neither Stripe nor RevenueCat orders deliveries). Shuffles within those bursts; when
 * `duplicate`, every event is also delivered a second time somewhere in its burst.
 */
export function reordered(
  events: readonly RecordedEvent[],
  options: { seed: number; duplicate?: boolean; shuffle?: boolean; windowMs?: number },
): Delivery[] {
  const next = random(options.seed);
  const windowMs = options.windowMs ?? 5000;
  const bursts: Delivery[][] = [];
  for (const delivery of inOrder(events)) {
    const burst = bursts.at(-1);
    const last = burst?.at(-1);
    if (burst && last && delivery.receivedAt.getTime() - last.receivedAt.getTime() < windowMs) {
      burst.push(delivery);
    } else {
      bursts.push([delivery]);
    }
  }
  return bursts.flatMap((burst) => {
    const items = options.duplicate ? [...burst, ...burst] : [...burst];
    if (options.shuffle !== false) {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [items[i], items[j]] = [items[j] as Delivery, items[i] as Delivery];
      }
    }
    return items;
  });
}
