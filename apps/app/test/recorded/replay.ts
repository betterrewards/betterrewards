import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import {
  APPLE_SANDBOX_API_BASE,
  type AppleAppStoreClient,
  type AppleNotificationHistoryItem,
  createAppleAppStoreClient,
} from "@betterrewards/app-store";
import {
  createGooglePlayClient,
  GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_PLAY_API_BASE,
  type GooglePlayClient,
  parseGooglePlayServiceAccountJson,
} from "@betterrewards/google-play";
import { Stripe } from "stripe";
import type { AppStoreEnv } from "../../src/server/billing/providers/app-store/config";
import {
  ingestAppleWebhook,
  reportAppleConversion,
  syncAppleNotificationHistory,
} from "../../src/server/billing/providers/app-store/process";
import type { GooglePlayEnv } from "../../src/server/billing/providers/google-play/config";
import {
  ingestGooglePlayWebhook,
  reportGooglePlayConversion,
  syncGooglePlayReconciliation,
} from "../../src/server/billing/providers/google-play/process";
import type { RevenueCatEnv } from "../../src/server/billing/providers/revenuecat/config";
import { ingestRevenueCatWebhook } from "../../src/server/billing/providers/revenuecat/process";
import type { Database } from "../../src/server/db/index";
import type { JobSender } from "../../src/server/queue";
import { installCheckClickId } from "../../src/server/services/install";
import { approveDue } from "../../src/server/services/ledger";
import { ownerOf } from "../helpers/test-db";
import { createStripeGateway } from "../../src/server/billing/providers/stripe/gateway";
import { ingestStripeWebhook } from "../../src/server/billing/providers/stripe/ingest";
import { processStripeEvent } from "../../src/server/billing/providers/stripe/process";

// Replays billing webhooks recorded from a real provider (e2e/sandbox/stripe.sh,
// e2e/sandbox/revenuecat.sh, scripts/e2e-google-play and scripts/e2e-app-store record them, see
// record.ts) through the real intake and processing, against the setup the live run had, and
// returns the resulting ledger. The live run's own ledger is the oracle: hand-written events only
// show the code matches our reading of the provider's docs, recorded ones show it matches what the
// provider sends.

export type Provider = "stripe" | "revenuecat" | "google_play" | "app_store";

/**
 * One delivery as the live instance received it. `path` tells multi-intake providers apart:
 * webhooks vs the app's purchase report (/api/track/conversion) vs reconciliation sync jobs.
 */
export type RecordedEvent = { receivedAt: string; body: string; path?: string };

export const GOOGLE_PLAY_WEBHOOK_PATH = "/api/webhooks/billing/google_play";
export const GOOGLE_PLAY_CONVERSION_PATH = "/api/track/conversion";
/**
 * A run of the Google Play reconciliation job, as the owner's "Sync now" starts it. With
 * `dueAll`, every tracked subscription was made due first (the live run stands in for the hours
 * between scheduled runs).
 */
export const GOOGLE_PLAY_SYNC_PATH = "job:google-play-sync";

export const APPLE_WEBHOOK_PATH = "/api/webhooks/billing/app_store";
export const APPLE_CONVERSION_PATH = "/api/track/conversion";
/** A run of Apple Notification History sync during replay. */
export const APPLE_SYNC_PATH = "job:app-store-sync";

/** One App Store Server API read recorded during a live App Store run. */
export type RecordedAppleCall = {
  recordedAt: string;
  method: string;
  /** Path and query below APPLE_SANDBOX_API_BASE. */
  path: string;
  status: number;
  body: string;
};

/**
 * One Google Play Developer API read, recorded when the notification it answers arrived.
 * Google Play notifications carry only a purchase token and processing reads the purchase's
 * current state, which changes as it renews: an answer is only valid for its moment.
 */
export type RecordedGoogleCall = {
  recordedAt: string;
  method: string;
  /** Path and query below GOOGLE_PLAY_API_BASE. */
  path: string;
  status: number;
  body: string;
};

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
  /** Google Play: the app's package and the API reads, by time. */
  packageName?: string;
  googleApi?: RecordedGoogleCall[];
  /** App Store: the app's bundleId and recorded App Store Server API answers. */
  appleBundleId?: string;
  appleApi?: RecordedAppleCall[];
  expected: ReferralState[];
};

/** Tables a replay needs, copied from the live run. Ledger, referrals and events are rebuilt. */
export const SETUP_TABLES = [
  "settings",
  "users",
  "programs",
  "program_web_products",
  "web_products",
  "web_prices",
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
const GOOGLE_PLAY_WEBHOOK_TOKEN = "gp_replay_recorded_fixture";
/** A recorded Google Play answer still describes a purchase this long after it was read. */
const GOOGLE_ANSWER_SLACK_MS = 2000;
/** Tolerance when replaying recorded Apple notifications around sync timestamps. */
const APPLE_ANSWER_SLACK_MS = 5000;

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

/** Tables mutated during replay; cleared between runs on a reused test database. */
const RUNTIME_TABLES = [
  "commission_entry_events",
  "commission_entry_items",
  "commission_entries",
  "referrals",
  "billing_events",
  "billing_provider_configs",
  "audit_events",
  "payout_items",
  "payouts",
  "payout_batches",
  "webhook_deliveries",
  "request_rate_limits",
] as const;

/** Setup tables that replay itself can write (`settings.attributionVerifiedAt`, inline token bindings). */
const MUTABLE_SETUP_TABLES = ["settings", "mobile_attribution_tokens"] as const;

const REPLAY_STRIPE_VERIFIER = new Stripe("sk_test_replay_recorded_fixture");

type ReplayTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Inserts recorded rows. Only the recorded columns that still exist are written, so columns
 * added since the fixture was recorded take their defaults (json_populate_recordset alone would
 * make them null, which a NOT NULL column rejects). A recorded key the schema no longer has is
 * a rename or a drop: fail loudly naming it instead of silently writing the column's default,
 * and re-record (or rewrite) the fixture — see scripts/e2e-record.
 */
const tableColumnsCache = new Map<string, Set<string>>();

async function tableColumns(tx: ReplayTransaction, table: string): Promise<Set<string>> {
  let known = tableColumnsCache.get(table);
  if (!known) {
    const existing = await tx.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_schema = current_schema() and table_name = ${table}`,
    );
    known = new Set(existing.rows.map((row) => row.column_name));
    tableColumnsCache.set(table, known);
  }
  return known;
}

/** Columns renamed since the fixtures were recorded: recorded name → current name. */
const RENAMED_COLUMNS: Record<string, string> = { network_listed: "listed" };

async function insertRecordedRows(
  tx: ReplayTransaction,
  table: string,
  recordedRows: readonly Record<string, unknown>[],
) {
  const records = recordedRows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([name, value]) => [RENAMED_COLUMNS[name] ?? name, value]),
    ),
  );
  const known = await tableColumns(tx, table);
  const recorded = [...new Set(records.flatMap((row) => Object.keys(row)))];
  // Columns dropped before the fixtures were last rewritten (the settings stripe_* columns
  // moved to billing_provider_configs in 0030; the partner network's profile id in 0043).
  // Anything else unknown is a rename that must not silently lose the recorded values.
  const ignored = new Set([
    "network_profile_id",
    "stripe_permissions",
    "stripe_permissions_checked_at",
    "stripe_api_key_encrypted",
    "stripe_api_key_last4",
    "stripe_webhook_secret_encrypted",
    "stripe_webhook_endpoint_id",
    "stripe_credentials_updated_at",
  ]);
  const unknown = recorded.filter((name) => !known.has(name) && !ignored.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `recorded fixture for ${table} has columns the schema no longer has: ${unknown.join(", ")} (renamed or dropped — re-record the fixture)`,
    );
  }
  const columns = recorded.filter((name) => known.has(name));
  const list = sql.join(
    columns.map((name) => sql.identifier(name)),
    sql`, `,
  );
  await tx.execute(
    sql`insert into ${sql.identifier(table)} (${list}) select ${list} from json_populate_recordset(null::${sql.identifier(table)}, ${JSON.stringify(records)}::json)`,
  );
}

async function insertSetupTables(
  tx: ReplayTransaction,
  setup: RecordedFixture["setup"],
  tables: readonly string[],
) {
  await tx.execute(sql`set local session_replication_role = replica`);
  for (const table of tables) {
    const tableRows = setup[table] ?? [];
    if (tableRows.length === 0) continue;
    await insertRecordedRows(tx, table, tableRows);
  }
}

async function loadSetup(db: Database, setup: RecordedFixture["setup"]) {
  await ownerOf(db).transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    for (const table of SETUP_TABLES) {
      const tableRows = setup[table] ?? [];
      await tx.execute(sql`delete from ${sql.identifier(table)}`);
      if (tableRows.length === 0) continue;
      await insertRecordedRows(tx, table, tableRows);
    }
  });
}

/**
 * Resets a throwaway replay database in one transaction using TRUNCATE (temporarily suspending the
 * ledger's truncate guard, then re-enabling it before replay runs). When `skipStaticSetup` is true
 * (reusing the same fixture on this database), static tables like `programs`, `partners`, and
 * `clicks` are preserved intact.
 */
export async function resetReplayDatabase(
  db: Database,
  fixture: RecordedFixture,
  options: { skipStaticSetup?: boolean } = {},
): Promise<void> {
  const tablesToReset = options.skipStaticSetup
    ? [...RUNTIME_TABLES, ...MUTABLE_SETUP_TABLES]
    : [...RUNTIME_TABLES, ...SETUP_TABLES];
  const tablesToInsert = options.skipStaticSetup ? MUTABLE_SETUP_TABLES : SETUP_TABLES;
  const truncateList = sql.join(
    tablesToReset.map((table) => sql.identifier(table)),
    sql`, `,
  );

  await ownerOf(db).transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`truncate table ${truncateList} restart identity cascade`);
    await insertSetupTables(tx, fixture.setup, tablesToInsert);
  });
}

/** The referrals of these partners and their commissions, comparable across databases. */
export async function snapshotLedger(
  db: Database,
  partnerEmails: readonly string[],
): Promise<ReferralState[]> {
  const referralRows = await rows(
    db,
    sql`select r.id, r.customer_key, p.email, r.click_id, r.subscription_status, r.subscription_ended_at is not null as ended
        from referrals r join partners p on p.id = r.partner_id
        where p.email in (${sql.join(
          partnerEmails.map((email) => sql`${email}`),
          sql`, `,
        )})
        order by r.customer_key`,
  );
  const states: ReferralState[] = [];
  for (const referral of referralRows) {
    const entries = await rows(
      db,
      sql`select kind || ' ' || amount || ' ' || currency || ' ' || state || coalesce(' ' || void_reason, '') || ' ' || coalesce(payment_key, '-') as entry
          from commission_entries where referral_id = ${referral.id as string}`,
    );
    states.push({
      customerKey: String(referral.customer_key),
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

/** A throwaway service account: replays sign their token requests, which are never sent. */
let replayServiceAccount: string | null = null;
function serviceAccountJson(): string {
  replayServiceAccount ??= JSON.stringify({
    client_email: "replay@replay.iam.gserviceaccount.com",
    private_key: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
    project_id: "replay",
  });
  return replayServiceAccount;
}

/**
 * A Google Play client answered from the recorded reads, as of `now`: for each request, the
 * latest answer recorded by then, or the first one when the replay runs ahead of the recording.
 * A request that was never recorded fails, so the replay cannot quietly take another path.
 */
export function googlePlayReplayClient(
  fixture: RecordedFixture,
  now: () => Date,
): GooglePlayClient {
  const calls = (fixture.googleApi ?? []).toSorted((a, b) =>
    a.recordedAt.localeCompare(b.recordedAt),
  );
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (url === GOOGLE_OAUTH_TOKEN_URL) {
      return Response.json({ access_token: "replay", expires_in: 3600 });
    }
    if (!url.startsWith(GOOGLE_PLAY_API_BASE)) throw new Error(`Unexpected Google call ${url}`);
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.slice(GOOGLE_PLAY_API_BASE.length);
    // A list's query holds the job's time window, which moves with the clock: match its path.
    const exact = calls.filter((call) => call.method === method && call.path === path);
    const answers =
      exact.length > 0
        ? exact
        : calls.filter(
            (call) => call.method === method && call.path.split("?")[0] === path.split("?")[0],
          );
    const by = now().getTime() + GOOGLE_ANSWER_SLACK_MS;
    const answer =
      answers.findLast((call) => new Date(call.recordedAt).getTime() <= by) ?? answers[0];
    if (!answer) throw new Error(`No recorded Google Play answer for ${method} ${path}`);
    return new Response(answer.body, {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  };
  return createGooglePlayClient({
    packageName: fixture.packageName ?? "",
    serviceAccount: parseGooglePlayServiceAccountJson(serviceAccountJson()),
    fetch: fetchFn,
    now,
  });
}

let replayAppleKey: string | null = null;
function appleReplayKeyPem(): string {
  replayAppleKey ??= generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  return replayAppleKey;
}

/**
 * An Apple App Store Server API client answered from recorded answers as of `now`.
 * Transaction reads return the recorded signedTransactionInfo; notification history returns
 * all recorded notifications seen up to `now + APPLE_ANSWER_SLACK_MS`.
 */
export function appleReplayClient(fixture: RecordedFixture, now: () => Date): AppleAppStoreClient {
  const calls = (fixture.appleApi ?? []).toSorted((a, b) =>
    a.recordedAt.localeCompare(b.recordedAt),
  );
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (!url.startsWith(APPLE_SANDBOX_API_BASE)) throw new Error(`Unexpected Apple call ${url}`);
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.slice(APPLE_SANDBOX_API_BASE.length);
    const basePath = path.split("?")[0];
    const by = now().getTime() + APPLE_ANSWER_SLACK_MS;

    if (method === "POST" && basePath === "/inApps/v1/notifications/history") {
      const seenPayloads = new Set<string>();
      const notificationHistory: AppleNotificationHistoryItem[] = [];
      for (const call of calls) {
        if (call.method !== "POST" || call.path.split("?")[0] !== basePath) continue;
        if (new Date(call.recordedAt).getTime() > by) continue;
        if (call.status >= 400) {
          return new Response(call.body, {
            status: call.status,
            headers: { "content-type": "application/json" },
          });
        }
        const parsed = JSON.parse(call.body) as
          | AppleNotificationHistoryItem
          | { notificationHistory?: AppleNotificationHistoryItem[] };
        const items =
          "notificationHistory" in parsed && Array.isArray(parsed.notificationHistory)
            ? parsed.notificationHistory
            : [parsed as AppleNotificationHistoryItem];
        for (const item of items) {
          if (!item?.signedPayload || seenPayloads.has(item.signedPayload)) continue;
          seenPayloads.add(item.signedPayload);
          notificationHistory.push({
            signedPayload: item.signedPayload,
            sendAttempts: item.sendAttempts ?? [],
          });
        }
      }
      return Response.json({ paginationToken: null, hasMore: false, notificationHistory });
    }

    const exact = calls.filter((call) => call.method === method && call.path === path);
    const answers =
      exact.length > 0
        ? exact
        : calls.filter((call) => call.method === method && call.path.split("?")[0] === basePath);
    const answer =
      answers.findLast((call) => new Date(call.recordedAt).getTime() <= by) ?? answers[0];
    if (!answer) throw new Error(`No recorded Apple API answer for ${method} ${path}`);
    return new Response(answer.body, {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  };
  return createAppleAppStoreClient({
    bundleId: fixture.appleBundleId ?? "",
    keyId: "replay",
    issuerId: "replay",
    privateKeyPem: appleReplayKeyPem(),
    environment: "Sandbox",
    fetch: fetchFn,
    now,
  });
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The order fields processing reads: the buyer's address and history never enter a fixture. */
function minimalOrder(body: string): string {
  const order = asRecord(JSON.parse(body));
  const lineItems = Array.isArray(order.lineItems) ? order.lineItems.map(asRecord) : [];
  return JSON.stringify({
    orderId: order.orderId,
    state: order.state,
    total: order.total,
    tax: order.tax,
    lineItems: lineItems.map((item) => ({
      productId: item.productId,
      total: item.total,
      tax: item.tax,
    })),
    orderHistory: {
      partialRefundEvents: (Array.isArray(asRecord(order.orderHistory).partialRefundEvents)
        ? (asRecord(order.orderHistory).partialRefundEvents as unknown[])
        : []
      )
        .map(asRecord)
        .map((event) => ({
          state: event.state,
          refundDetails: {
            total: asRecord(event.refundDetails).total,
            tax: asRecord(event.refundDetails).tax,
          },
        })),
    },
  });
}

/** Every string inside a JSON value, with `replace` applied. */
function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === "string") return replace(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, replace));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapStrings(item, replace)]),
    );
  }
  return value;
}

/**
 * A Google Play fixture without the run's identifiers: orders keep only the fields processing
 * reads, and the package, the tester's account ids, the purchase tokens and the Pub/Sub
 * subscription become placeholders, the same everywhere, so the fixture still replays.
 */
export function pseudonymizeGooglePlay(fixture: RecordedFixture): RecordedFixture {
  const replacements = new Map<string, string>();
  const add = (real: unknown, fake: (n: number) => string) => {
    if (typeof real === "string" && real && !replacements.has(real)) {
      replacements.set(real, fake(replacements.size + 1));
    }
  };
  if (fixture.packageName) replacements.set(fixture.packageName, "com.example.app");

  const events = fixture.events.map((event) => {
    const body = asRecord(JSON.parse(event.body));
    if (event.path === GOOGLE_PLAY_SYNC_PATH) return { event, body };
    if (event.path === GOOGLE_PLAY_CONVERSION_PATH) {
      add(body.purchaseToken, (n) => `purchase-token-${n}`);
      add(body.userId ?? body.externalAccountId, (n) => `app-user-${n}`);
      return { event, body };
    }
    const message = asRecord(body.message);
    const data = asRecord(
      JSON.parse(
        Buffer.from(typeof message.data === "string" ? message.data : "", "base64").toString(
          "utf8",
        ),
      ),
    );
    for (const key of ["subscriptionNotification", "voidedPurchaseNotification"]) {
      add(asRecord(data[key]).purchaseToken, (n) => `purchase-token-${n}`);
    }
    add(body.subscription, () => "projects/example/subscriptions/e2e");
    return { event, body: { ...body, message: { ...message, data } } };
  });
  const googleApi = (fixture.googleApi ?? []).map((call) => {
    const isOrder = /\/orders\//.test(call.path);
    const body = asRecord(JSON.parse(isOrder ? minimalOrder(call.body) : call.body));
    add(body.linkedPurchaseToken, (n) => `purchase-token-${n}`);
    const ids = asRecord(body.externalAccountIdentifiers);
    add(ids.obfuscatedExternalAccountId, (n) => `app-user-${n}`);
    add(ids.obfuscatedExternalProfileId, (n) => `app-profile-${n}`);
    const token = /\/tokens\/([^/?]+)/.exec(call.path)?.[1];
    if (token) add(decodeURIComponent(token), (n) => `purchase-token-${n}`);
    return { call, body };
  });

  const ordered = [...replacements].toSorted(([a], [b]) => b.length - a.length);
  const replace = (text: string) =>
    ordered.reduce((out, [real, fake]) => out.split(real).join(fake), text);
  const scrub = <T>(value: T): T => mapStrings(value, replace) as T;

  return {
    ...fixture,
    packageName: replace(fixture.packageName ?? ""),
    setup: scrub(fixture.setup),
    expected: scrub(fixture.expected),
    events: events.map(({ event, body }) => {
      const clean = scrub(body);
      if (event.path === GOOGLE_PLAY_CONVERSION_PATH || event.path === GOOGLE_PLAY_SYNC_PATH) {
        return { ...event, body: JSON.stringify(clean) };
      }
      const message = asRecord(clean.message);
      const data = Buffer.from(JSON.stringify(message.data)).toString("base64");
      return { ...event, body: JSON.stringify({ ...clean, message: { ...message, data } }) };
    }),
    googleApi: googleApi.map(({ call, body }) => ({
      ...call,
      path: replace(call.path),
      body: JSON.stringify(scrub(body)),
    })),
  };
}

export type Delivery = { index: number; receivedAt: Date };

export type ReplayResult = {
  ledger: ReferralState[];
  /** Deliveries still failing after every retry, with the last error. */
  failed: { index: number; error: string }[];
};

/**
 * Delivers the recorded events in the given order through the real intake and processing,
 * retrying failures as the queue (Stripe) or the provider's redelivery (RevenueCat, Pub/Sub) would, and
 * running the approval job at each delivery's time.
 */
export async function replay(
  db: Database,
  fixture: RecordedFixture,
  deliveries: readonly Delivery[],
  stripe: Stripe | null,
  options: {
    skipSetup?: boolean;
    trustedRootFingerprints?: readonly string[];
    skipDateCheck?: boolean;
  } = {},
): Promise<ReplayResult> {
  if (!options.skipSetup) await loadSetup(db, fixture.setup);
  const jobs: JobSender = { send: async () => {} };
  let now = new Date(0);
  let lastApprovedAtMs = -1;
  let deliveredAny = false;
  const gateway = stripe ? createStripeGateway(stripe) : null;
  const verifier = REPLAY_STRIPE_VERIFIER;
  const rcEnv: RevenueCatEnv = {
    AUTH_SECRET: REPLAY_AUTH_SECRET,
    PREVIOUS_AUTH_SECRET: undefined,
    REVENUECAT_WEBHOOK_SECRET,
    REVENUECAT_MODE: "sandbox",
  };
  const gpEnv: GooglePlayEnv = {
    AUTH_SECRET: REPLAY_AUTH_SECRET,
    PREVIOUS_AUTH_SECRET: undefined,
    GOOGLE_PLAY_PACKAGE_NAME: fixture.packageName,
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON:
      fixture.provider === "google_play" ? serviceAccountJson() : undefined,
    GOOGLE_PLAY_WEBHOOK_TOKEN,
    GOOGLE_PLAY_MODE: "sandbox",
  };
  const gpClient =
    fixture.provider === "google_play" ? googlePlayReplayClient(fixture, () => now) : undefined;
  const appleEnv: AppStoreEnv = {
    AUTH_SECRET: REPLAY_AUTH_SECRET,
    PREVIOUS_AUTH_SECRET: undefined,
    APP_STORE_BUNDLE_ID: fixture.appleBundleId,
    APP_STORE_KEY_ID: fixture.provider === "app_store" ? "replay" : undefined,
    APP_STORE_ISSUER_ID: fixture.provider === "app_store" ? "replay" : undefined,
    APP_STORE_PRIVATE_KEY: fixture.provider === "app_store" ? appleReplayKeyPem() : undefined,
    APP_STORE_MODE: "sandbox",
  };
  const appleClient =
    fixture.provider === "app_store" ? appleReplayClient(fixture, () => now) : undefined;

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
          request: new Request("https://replay.example.com/api/webhooks/billing/stripe", {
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
      if (fixture.provider === "google_play") {
        if (event.path === GOOGLE_PLAY_SYNC_PATH) {
          const job = JSON.parse(event.body) as { dueAll?: boolean };
          if (job.dueAll) {
            await db.execute(
              sql`update referrals set next_sync_at = ${now} where customer_key like 'gplay:%' and next_sync_at is not null`,
            );
          }
          const sync = await syncGooglePlayReconciliation({
            db,
            env: gpEnv,
            jobs,
            client: gpClient,
            now: () => now,
          });
          return sync.failed > 0 ? `sync failed ${sync.failed}` : null;
        }
        if (event.path === GOOGLE_PLAY_CONVERSION_PATH) {
          const report = JSON.parse(event.body) as Record<string, string | undefined>;
          const result = await reportGooglePlayConversion({
            purchaseToken: report.purchaseToken ?? "",
            productId: report.productId,
            purchaseKind: report.purchaseKind as "subscription" | "one_time" | undefined,
            attributionId: report.attributionId,
            externalAccountId: report.userId ?? report.externalAccountId,
            db,
            env: gpEnv,
            jobs,
            client: gpClient,
            now: () => now,
          });
          return !result.ok && result.status >= 500 ? `conversion ${result.status}` : null;
        }
        const response = await ingestGooglePlayWebhook({
          request: new Request(
            `https://replay.example.com${GOOGLE_PLAY_WEBHOOK_PATH}?token=${GOOGLE_PLAY_WEBHOOK_TOKEN}`,
            { method: "POST", headers: { "content-type": "application/json" }, body: event.body },
          ),
          db,
          env: gpEnv,
          jobs,
          client: gpClient,
          now: () => now,
        });
        return response.status >= 500 ? `webhook ${response.status}` : null;
      }
      if (fixture.provider === "app_store") {
        if (event.path === APPLE_SYNC_PATH) {
          const job = event.body ? (JSON.parse(event.body) as { startDateMs?: number }) : {};
          const sync = await syncAppleNotificationHistory({
            db,
            env: appleEnv,
            jobs,
            client: appleClient,
            now: () => now,
            startDateMs: job.startDateMs,
            trustedRootFingerprints: options.trustedRootFingerprints,
            skipDateCheck: options.skipDateCheck,
          });
          return sync.failed > 0 ? `sync failed ${sync.failed}` : null;
        }
        if (event.path === APPLE_CONVERSION_PATH) {
          const report = JSON.parse(event.body) as Record<string, string | undefined>;
          const result = await reportAppleConversion({
            transactionId: report.transactionId ?? "",
            attributionId: report.attributionId,
            externalAccountId: report.userId ?? report.externalAccountId,
            db,
            env: appleEnv,
            jobs,
            client: appleClient,
            now: () => now,
            trustedRootFingerprints: options.trustedRootFingerprints,
            skipDateCheck: options.skipDateCheck,
          });
          return !result.ok && result.status >= 500 ? `conversion ${result.status}` : null;
        }
        const response = await ingestAppleWebhook({
          request: new Request(`https://replay.example.com${APPLE_WEBHOOK_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: event.body,
          }),
          db,
          env: appleEnv,
          jobs,
          now: () => now,
          trustedRootFingerprints: options.trustedRootFingerprints,
          skipDateCheck: options.skipDateCheck,
        });
        return response.status >= 500 ? `webhook ${response.status}` : null;
      }
      const response = await ingestRevenueCatWebhook({
        request: new Request("https://replay.example.com/api/webhooks/billing/revenuecat", {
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
    if (deliveredAny && now.getTime() > lastApprovedAtMs) {
      await approveDue(db, now);
      lastApprovedAtMs = now.getTime();
    }
    const error = await deliver(delivery.index);
    deliveredAny = true;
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
 * (no provider orders its deliveries). Shuffles within those bursts; when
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
