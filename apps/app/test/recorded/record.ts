import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { closeDatabase, createDatabase } from "../../src/server/db/index";
import { createTestDatabase } from "../helpers/test-db";
import {
  inOrder,
  type Provider,
  type RecordedApiCall,
  type RecordedAppleCall,
  type RecordedEvent,
  type RecordedFixture,
  type RecordedGoogleCall,
  pseudonymizeGooglePlay,
  replay,
  snapshotLedger,
  snapshotSetup,
  stripeApi,
} from "./replay";

// Builds a replay fixture at the end of a live end-to-end run, before it cleans up:
//
// - the webhooks the instance received, from the recording proxy (scripts/e2e-record/proxy.mjs)
// - the setup tables of the live database, without credentials
// - the live ledger of the partners in scope: the oracle a replay must reach
// - for Stripe, the API reads processing makes, recorded from the live API while the run's
//   objects still exist, by replaying the events once in recorded order
// - for Google Play, the API reads the run recorded as each notification arrived
//   (GOOGLE_API_FILE): a purchase's state changes as it renews, so they cannot be read later.
//   The fixture is pseudonymized: orders keep only what processing reads (no buyer address or history),
//   and the package, account ids and purchase tokens become placeholders
//
// It then checks that this replay reaches the live ledger, and fails when it does not: a
// fixture that cannot reproduce its own run is not evidence of anything.
//
// Env: PROVIDER (stripe | revenuecat | google_play | apple_iap), SCENARIO, EVENTS_FILE, WEBHOOK_PATH (comma
// separated), SINCE (ISO time; earlier deliveries are left out), PARTNER_EMAILS (comma
// separated), LIVE_DATABASE_URL, TEST_DATABASE_URL (same server: a throwaway database is
// created there), OUT (.json or .json.gz), STRIPE_API_KEY (Stripe), GOOGLE_API_FILE and
// GOOGLE_PLAY_PACKAGE_NAME (Google Play), APPLE_API_FILE and APPLE_IAP_BUNDLE_ID (Apple IAP).

const env = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const provider = env("PROVIDER") as Provider;
if (!["stripe", "revenuecat", "google_play", "apple_iap"].includes(provider)) {
  throw new Error("PROVIDER is invalid");
}
const since = new Date(process.env.SINCE?.trim() || 0);
const paths = env("WEBHOOK_PATH")
  .split(",")
  .map((path) => path.trim());
const partnerEmails = env("PARTNER_EMAILS")
  .split(",")
  .map((email) => email.trim());
const out = env("OUT");

const keepPath = provider === "google_play" || provider === "apple_iap";
const events: RecordedEvent[] = readFileSync(env("EVENTS_FILE"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as RecordedEvent & { path: string })
  .filter((event) => paths.includes(event.path) && new Date(event.receivedAt) >= since)
  .map(({ receivedAt, body, path }) =>
    keepPath ? { receivedAt, body, path } : { receivedAt, body },
  );
const googleApi: RecordedGoogleCall[] | undefined =
  provider === "google_play"
    ? readFileSync(env("GOOGLE_API_FILE"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RecordedGoogleCall)
    : undefined;
const appleApi: RecordedAppleCall[] | undefined =
  provider === "apple_iap"
    ? readFileSync(env("APPLE_API_FILE"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RecordedAppleCall)
    : undefined;

const live = createDatabase(env("LIVE_DATABASE_URL"), { max: 2 });
let fixture: RecordedFixture;
try {
  fixture = {
    version: 1,
    provider,
    scenario: env("SCENARIO"),
    endedAt: new Date().toISOString(),
    partnerEmails,
    setup: await snapshotSetup(live),
    events,
    ...(googleApi ? { packageName: env("GOOGLE_PLAY_PACKAGE_NAME"), googleApi } : {}),
    ...(appleApi ? { appleBundleId: env("APPLE_IAP_BUNDLE_ID"), appleApi } : {}),
    expected: await snapshotLedger(live, partnerEmails),
  };
} finally {
  await closeDatabase(live);
}
if (provider === "google_play") fixture = pseudonymizeGooglePlay(fixture);

const calls: RecordedApiCall[] = [];
const scratch = await createTestDatabase();
let result: Awaited<ReturnType<typeof replay>>;
try {
  result = await replay(
    scratch.db,
    fixture,
    inOrder(events),
    provider === "stripe" ? stripeApi({ record: calls, apiKey: env("STRIPE_API_KEY") }) : null,
  );
} finally {
  await scratch.drop();
}
if (provider === "stripe") fixture.stripeApi = calls;

mkdirSync(dirname(out), { recursive: true });
const json = JSON.stringify(fixture);
writeFileSync(out, out.endsWith(".gz") ? gzipSync(json) : json);
console.info(
  `[record] ${events.length} ${provider} deliveries, ${calls.length + (googleApi?.length ?? 0) + (appleApi?.length ?? 0)} API reads, ${fixture.expected.length} referrals in scope -> ${out}`,
);

const problems: string[] = [];
if (fixture.expected.length === 0) problems.push("no referral of these partners in the live run");
for (const failure of result.failed) {
  problems.push(`delivery ${failure.index} still fails: ${failure.error}`);
}
if (!isDeepStrictEqual(result.ledger, fixture.expected)) {
  problems.push(
    `the replay does not reach the live ledger\n-- live\n${JSON.stringify(fixture.expected, null, 1)}\n-- replay\n${JSON.stringify(result.ledger, null, 1)}`,
  );
}
if (problems.length > 0) {
  console.error(`[record] ${problems.join("\n")}`);
  process.exitCode = 1;
} else {
  console.info("[record] the in-order replay reaches the live ledger");
}
