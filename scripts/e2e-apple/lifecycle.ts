import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  type AppleDecodedTransaction,
  type AppleNotificationPayload,
  createAppleAppStoreClient,
  verifyAppleNotificationV2,
  verifyAppleTransactionJws,
} from "../../plugins/billing/apple-iap/src/index";

// App Store lifecycle against the real app, run by lifecycle.sh. A tester buys a subscription in
// the app's TestFlight build (the sandbox environment) while it runs. Apple has no pull
// subscription like Pub/Sub, but it keeps every notification it sends in its Notification
// History: this run reads it every 15 seconds to follow the tester, and the instance's own sync
// job reads it every minute, which is how renewals, upgrades and expirations reach the ledger.
//
// LIFECYCLE_MODE=live (default), with the tester at the device:
// - the tester subscribes; the run reports the purchase as the app does (POST
//   /api/track/conversion with the attribution id and the app's appAccountToken): it is
//   attributed to the partner's click and earns 30% (a free trial: nothing until it converts)
// - the tester upgrades: DID_CHANGE_RENEWAL_PREF (UPGRADE) carries the new transaction, and the
//   sync job earns on it without the app reporting it
// - the tester downgrades (effective at the next renewal: nothing earns now), then turns off
//   auto-renew (DID_CHANGE_RENEWAL_STATUS)
// The run ends with the original transaction id and the time to pass to a followup.
//
// LIFECYCLE_MODE=followup, a day or more later (TestFlight renews daily, up to 6 times a week),
// with ORIGINAL_TRANSACTION_ID and SINCE from the live run: a fresh instance is told about the
// purchase as the app would, then the owner's "Sync history now" reads the history since then,
// and every renewal must earn once and EXPIRED end the referral.
//
// Notifications of other testers' purchases are verified and dropped unread.

type Page = {
  goto(url: string): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  selectOption(selector: string, value: string): Promise<unknown>;
  waitForSelector(selector: string): Promise<unknown>;
  waitForLoadState(state: string): Promise<void>;
  locator(selector: string): {
    first(): {
      fill(value: string): Promise<void>;
      click(): Promise<void>;
      selectOption(value: string): Promise<unknown>;
    };
  };
};
type Browser = {
  newContext(options: object): Promise<{ newPage(): Promise<Page> }>;
  close(): Promise<void>;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
type Launcher = { chromium: { launch(options: object): Promise<Browser> } };
const isLauncher = (value: unknown): value is Launcher =>
  isRecord(value) && isRecord(value.chromium);
/** playwright-core, installed by the runner outside the workspace. */
const playwright: unknown = createRequire(
  `${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/node_modules/`,
)("playwright-core");
if (!isLauncher(playwright)) throw new Error("playwright-core is not installed in PLAYWRIGHT_DIR");

const APP = process.env.APP_URL ?? "http://localhost:3500";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8435";
const PG = process.env.POSTGRES_CONTAINER ?? "br-e2e-ios-postgres-1";
const WAIT_MS = Number(process.env.WAIT_MINUTES ?? "15") * 60_000;
const FOLLOWUP = process.env.LIFECYCLE_MODE === "followup";
const RECORD_EVENTS = process.env.RECORD_EVENTS ?? "";
const RECORD_APPLE_API = process.env.RECORD_APPLE_API ?? "";
const CONVERSION_PATH = "/api/track/conversion";
const SYNC_PATH = "job:apple-sync";
const RUN = `br-e2e-${Date.now().toString(36)}`;

function recordEvent(path: string, payload: string, receivedAt = new Date().toISOString()) {
  if (!RECORD_EVENTS) return;
  appendFileSync(RECORD_EVENTS, `${JSON.stringify({ receivedAt, path, body: payload })}\n`);
}

function recordAppleCall(
  method: string,
  path: string,
  payload: unknown,
  recordedAt = new Date().toISOString(),
) {
  if (!RECORD_APPLE_API) return;
  appendFileSync(
    RECORD_APPLE_API,
    `${JSON.stringify({ recordedAt, method, path, status: 200, body: JSON.stringify(payload) })}\n`,
  );
}

const bundleId = process.env.APPLE_IAP_BUNDLE_ID?.trim() ?? "";
const apple = createAppleAppStoreClient({
  bundleId,
  keyId: process.env.APPLE_IAP_KEY_ID?.trim() ?? "",
  issuerId: process.env.APPLE_IAP_ISSUER_ID?.trim() ?? "",
  privateKeyPem: process.env.APPLE_IAP_PRIVATE_KEY ?? "",
  environment: "Sandbox",
});

const db = (query: string) =>
  execFileSync("docker", [
    "exec",
    PG,
    "psql",
    "-U",
    "betterrewards",
    "-d",
    "betterrewards",
    "-tAc",
    query,
  ])
    .toString()
    .trim();
const check = (cond: unknown, message: string) => {
  if (!cond) throw new Error(`FAILED: ${message}`);
  console.info(`  ok: ${message}`);
};
const step = (name: string) => console.info(`\n== ${name}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor<T>(what: string, fn: () => T | Promise<T>, timeoutMs = 180_000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(5000);
  }
}

async function body(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json().catch(() => null);
  return isRecord(value) ? value : {};
}

async function mailTo(to: string, after: Date, subject: RegExp) {
  return waitFor(`mail to ${to}`, async () => {
    const list = await body(
      await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`),
    );
    const message = records(list.messages).find(
      (m) => new Date(text(m.Created)) > after && subject.test(text(m.Subject)),
    );
    return message
      ? text((await body(await fetch(`${MAIL}/api/v1/message/${text(message.ID)}`))).Text)
      : null;
  });
}

async function signIn(page: Page, email: string) {
  const started = new Date();
  await page.goto(`${APP}/login`);
  await page.fill("#email", email);
  await page.click('button[type="submit"]');
  await page.waitForSelector("text=/Check your inbox/");
  const mail = await mailTo(email, started, /sign[- ]in/i);
  await page.goto(mail.match(/https?:\/\/\S+/)?.[0] ?? "");
  await page.waitForLoadState("networkidle");
  check(true, `${email} signed in`);
}

/** The input of a kit `Field`: the first control next to the label with this exact text. */
const field = (page: Page, label: string) =>
  page
    .locator(
      `xpath=(//label[normalize-space()="${label}"]/..//*[self::input or self::select or self::textarea])[1]`,
    )
    .first();

/** A program with a 30% lifetime rate and a 30-day hold, an approved partner, and a click. */
async function programWithPartner(page: Page) {
  const name = "Ian Apple";
  const email = "ian@example.com";
  await page.goto(`${APP}/admin/programs`);
  await page.click('button:has-text("New program")');
  await field(page, "Name").fill(`${RUN} App`);
  await field(page, "Landing page URL").fill("https://www.saas.example.com/");
  await field(page, "Percent").fill("30");
  await field(page, "Pays on").selectOption("lifetime");
  await page.click('summary:has-text("Advanced terms")');
  await field(page, "Hold period (days)").fill("30");
  await page.locator('form button[type="submit"]').first().click();
  const programId = await waitFor("program", () =>
    db(`select id from programs where name = '${RUN} App'`),
  );
  await page.goto(`${APP}/admin/partners`);
  await page.click('button:has-text("Add partner")');
  await page.fill("#p-name", name);
  await page.fill("#p-email", email);
  await page.selectOption("#p-program", programId);
  await page.locator('form button[type="submit"]').first().click();
  const partnerId = await waitFor(`partner ${name}`, () =>
    db(
      `select id from partners where email = '${email}' and program_id = '${programId}' and status = 'approved'`,
    ),
  );
  const code = db(`select code from referral_codes where partner_id = '${partnerId}' limit 1`);
  check(Boolean(code), `partner ${name} with code ${code}, 30% lifetime, hold 30 days`);
  const click = await body(
    await fetch(`${APP}/api/track/click`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code, url: `https://www.saas.example.com/?via=${code}` }),
    }),
  );
  const clickId = text(click.clickId);
  check(clickId.startsWith("clk_"), `${name}: link click recorded`);
  return clickId;
}

/** Commission rows of the referral created from this click: "kind amount currency state". */
const ledgerFor = (clickId: string) =>
  db(
    `select e.kind || ' ' || e.amount || ' ' || e.currency || ' ' || e.state || coalesce(' ' || e.void_reason, '') || ' ' || coalesce(e.payment_key, '') from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${clickId}' order by e.created_at, e.id`,
  )
    .split("\n")
    .filter(Boolean);
const referralStatus = (clickId: string) =>
  db(
    `select coalesce(subscription_status, '-') || ' ' || (subscription_ended_at is not null) from referrals where click_id = '${clickId}'`,
  );
/** Apple notifications the instance failed to process. */
const failedEvents = () =>
  db(
    "select count(*) from billing_provider_events where provider = 'apple_iap' and status = 'failed'",
  );

// ---- Following the tester through Notification History ---------------------------------

type Seen = {
  type: string;
  subtype: string;
  at: number;
  transaction: AppleDecodedTransaction | null;
};
const tester = {
  originalTransactionId: process.env.ORIGINAL_TRANSACTION_ID?.trim() ?? "",
  notifications: [] as Seen[],
};
const seenUuids = new Set<string>();
const runStart = Date.now();
const historyFrom = FOLLOWUP ? Date.parse(process.env.SINCE ?? "") : runStart - 2 * 60_000;
let dropped = 0;

const describe = (seen: Seen) => {
  const tx = seen.transaction;
  const price =
    tx && typeof tx.price === "number" ? ` ${tx.price / 1000} ${tx.currency ?? ""}` : "";
  return `${seen.type}${seen.subtype ? `/${seen.subtype}` : ""} ${tx?.productId ?? "-"}${price} (transaction ${tx?.transactionId ?? "-"}, ${tx?.transactionReason ?? "-"})`;
};

/** Reads the history since the run began; returns this tester's new notifications. */
async function readHistory(): Promise<Seen[]> {
  const fresh: Seen[] = [];
  let paginationToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await apple.getNotificationHistory({
      startDate: historyFrom,
      endDate: Date.now(),
      paginationToken,
    });
    for (const item of res.notificationHistory) {
      const verified = verifyAppleNotificationV2(item.signedPayload, {
        expectedBundleId: bundleId,
        expectedEnvironment: "Sandbox",
      });
      const notification: AppleNotificationPayload = verified.notification;
      if (seenUuids.has(notification.notificationUUID)) continue;
      seenUuids.add(notification.notificationUUID);
      const tx = verified.transaction;
      const original = tx?.originalTransactionId ?? verified.renewalInfo?.originalTransactionId;
      // The live run's tester: the first new subscription bought since the run began.
      if (
        !tester.originalTransactionId &&
        !FOLLOWUP &&
        notification.notificationType === "SUBSCRIBED" &&
        tx &&
        (tx.purchaseDate ?? 0) >= runStart - 2 * 60_000
      ) {
        tester.originalTransactionId = tx.originalTransactionId;
      }
      if (!original || original !== tester.originalTransactionId) {
        dropped++;
        continue;
      }
      const seen: Seen = {
        type: notification.notificationType,
        subtype: notification.subtype ?? "",
        at: notification.signedDate ?? Date.now(),
        transaction: tx,
      };
      tester.notifications.push(seen);
      fresh.push(seen);
      const recordedAt = new Date().toISOString();
      recordAppleCall("POST", "/inApps/v1/notifications/history", item, recordedAt);
      if (!FOLLOWUP) {
        recordEvent(
          SYNC_PATH,
          JSON.stringify({ startDateMs: historyFrom }),
          new Date(Date.now() + 1500).toISOString(),
        );
      }
      console.info(
        `  +${((seen.at - runStart) / 60_000).toFixed(1)} min: ${describe(seen)}${tx?.appAccountToken ? " (with appAccountToken)" : ""}`,
      );
    }
    if (!res.hasMore || !res.paginationToken) break;
    paginationToken = res.paginationToken;
  }
  return fresh;
}

const following = { on: true };
const follow = (async () => {
  while (following.on) {
    try {
      await readHistory();
    } catch (error) {
      console.error("  history:", error instanceof Error ? error.message : String(error));
    }
    await sleep(15_000);
  }
})();

const notified = (type: string, subtype?: string) =>
  tester.notifications.find(
    (seen) => seen.type === type && (subtype === undefined || seen.subtype === subtype),
  );

/** Reports a purchase as the app does after StoreKit returns it. */
async function reportAsTheApp(transaction: AppleDecodedTransaction, clickId: string) {
  if (RECORD_APPLE_API) {
    const info = await apple.getTransactionInfo(transaction.transactionId);
    recordAppleCall(
      "GET",
      `/inApps/v1/transactions/${encodeURIComponent(transaction.transactionId)}`,
      info,
    );
  }
  const payload = JSON.stringify({
    platform: "ios",
    transactionId: transaction.transactionId,
    attributionId: clickId,
    ...(transaction.appAccountToken ? { externalAccountId: transaction.appAccountToken } : {}),
  });
  recordEvent(CONVERSION_PATH, payload);
  const response = await fetch(`${APP}/api/track/conversion`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  const json = await body(response);
  console.info(`  the app reported transaction ${transaction.transactionId}: ${response.status}`);
  return { status: response.status, json };
}

// ---- The run --------------------------------------------------------------------------------

const browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM });
let failed = false;
try {
  step("owner: a 30% lifetime program with a 30-day hold, and a partner");
  db(
    `update settings set business_name = 'Acme', website_url = 'https://www.saas.example.com/', onboarding_completed_at = now()`,
  );
  const owner = await (await browser.newContext({ locale: "en-US" })).newPage();
  await signIn(owner, "owner@acme.example.com");
  const clickId = await programWithPartner(owner);
  const auth = await apple.verifyCredentials();
  check(auth.authenticated, "the App Store Server API key works for the app (Sandbox)");

  if (FOLLOWUP) {
    step("followup: the live run's purchase, then what Apple reported since");
    if (!tester.originalTransactionId || !Number.isFinite(historyFrom)) {
      throw new Error("followup needs ORIGINAL_TRANSACTION_ID and SINCE from the live run");
    }
    // The instance's sync job starts reading where the live run began.
    db(
      `insert into billing_provider_configs (provider, enabled, mode, config) values ('apple_iap', false, 'sandbox', jsonb_build_object('lastSyncedAt', '${new Date(historyFrom).toISOString()}')) on conflict (provider) do update set config = billing_provider_configs.config || excluded.config`,
    );
    const first = verifyAppleTransactionJws(
      (await apple.getTransactionInfo(tester.originalTransactionId)).signedTransactionInfo,
    );
    const report = await reportAsTheApp(first, clickId);
    check(report.status === 200, "the app's report of the first purchase is accepted");
    await waitFor("a referral", () => db(`select id from referrals where click_id = '${clickId}'`));
    check(true, "the purchase is attributed to the partner's click");
    await waitFor("the history since the live run", async () => {
      await readHistory();
      return tester.notifications.length > 0;
    });
    // The owner's "Sync history now" reads the same history into the instance.
    await owner.goto(`${APP}/admin/apple`);
    await owner.click('button:has-text("Sync history now")');
    await owner.waitForSelector("text=/Notification history synced/");
    await readHistory();
    recordEvent(SYNC_PATH, JSON.stringify({ startDateMs: historyFrom }));
    const paid = tester.notifications.filter(
      (seen) =>
        (seen.type === "SUBSCRIBED" ||
          seen.type === "DID_RENEW" ||
          (seen.type === "DID_CHANGE_RENEWAL_PREF" && seen.subtype === "UPGRADE")) &&
        (seen.transaction?.price ?? 0) > 0,
    );
    const paidIds = new Set(paid.map((seen) => seen.transaction?.transactionId));
    const earnings = ledgerFor(clickId).filter((row) => row.startsWith("earning"));
    console.info(`  ledger:\n    ${ledgerFor(clickId).join("\n    ")}`);
    check(
      earnings.length === paidIds.size,
      `each paid transaction earns once (${paidIds.size} paid, ${earnings.length} earnings)`,
    );
    const renewals = tester.notifications.filter((seen) => seen.type === "DID_RENEW").length;
    console.info(`  renewals reported by Apple: ${renewals}`);
    if (notified("EXPIRED")) {
      await waitFor("the referral to end", () => referralStatus(clickId).endsWith("true"));
      check(true, "EXPIRED ends the referral");
    } else {
      console.info("  (no EXPIRED yet: the subscription is still in its last period)");
    }
  } else {
    await waitFor("the instance's Apple sync job", () =>
      db(
        "select config->>'lastSyncedAt' from billing_provider_configs where provider = 'apple_iap'",
      ),
    );
    check(true, "the instance's Apple sync job reads Notification History every minute");
    step("the tester subscribes in the TestFlight build");
    console.info(
      `  NOW: in the app's TestFlight build, subscribe to a monthly plan (for example standard). Waiting ${WAIT_MS / 60_000} minutes.`,
    );
    const bought = await waitFor(
      "the purchase",
      () => notified("SUBSCRIBED")?.transaction ?? null,
      WAIT_MS,
    );
    check(
      true,
      `purchase of ${bought.productId} (${bought.currency}) seen in Notification History`,
    );
    console.info(
      `  appAccountToken: ${bought.appAccountToken ? "set by the app" : "NOT set (StoreKit purchase(options: [.appAccountToken(...)]) is needed for attribution)"}`,
    );
    const report = await reportAsTheApp(bought, clickId);
    check(report.status === 200, "the app's report of the purchase is accepted");
    check(
      bought.appAccountToken,
      "the purchase carries an appAccountToken (without it App Store purchases cannot be attributed)",
    );
    await waitFor("a referral", () => db(`select id from referrals where click_id = '${clickId}'`));
    check(true, "the purchase is attributed to the partner's click");
    if ((bought.price ?? 0) > 0) {
      check(
        ledgerFor(clickId).some((row) => row.includes(`apple:${bought.transactionId}`)),
        `it earns 30%: ${ledgerFor(clickId).join(", ")}`,
      );
    } else {
      // A free trial pays nothing: the referral waits for the first paid period (followup).
      check(ledgerFor(clickId).length === 0, "a free trial earns nothing yet");
    }

    step("the tester upgrades: the sync job earns on the new transaction");
    console.info(
      `  NOW: upgrade the subscription to a higher tier (for example pro) in the app. Waiting ${WAIT_MS / 60_000} minutes.`,
    );
    const upgrade = await waitFor(
      "the upgrade",
      () => notified("DID_CHANGE_RENEWAL_PREF", "UPGRADE") ?? null,
      WAIT_MS,
    );
    const upgraded = upgrade.transaction;
    check(
      upgraded && upgraded.transactionId !== bought.transactionId,
      `DID_CHANGE_RENEWAL_PREF/UPGRADE carries a new transaction (${upgraded?.productId}, ${upgraded?.transactionReason})`,
    );
    if ((upgraded?.price ?? 0) > 0) {
      await waitFor(
        "the upgrade's commission",
        () => ledgerFor(clickId).some((row) => row.includes(`apple:${upgraded?.transactionId}`)),
        240_000,
      );
      check(true, `the sync job earns on it: ${ledgerFor(clickId).join(", ")}`);
    } else {
      await sleep(120_000);
      check(
        !ledgerFor(clickId).some((row) => row.includes(`apple:${upgraded?.transactionId}`)),
        "an upgrade still in the free trial pays nothing, and earns nothing",
      );
    }

    step("the tester downgrades: it waits for the next renewal");
    console.info(
      `  NOW: change the subscription back to the lower tier (for example standard). Waiting ${WAIT_MS / 60_000} minutes.`,
    );
    await waitFor(
      "the downgrade",
      () => notified("DID_CHANGE_RENEWAL_PREF", "DOWNGRADE") ?? null,
      WAIT_MS,
    );
    const before = ledgerFor(clickId).length;
    await sleep(120_000);
    check(ledgerFor(clickId).length === before, "a downgrade earns nothing now");

    step("the tester turns off auto-renew");
    console.info(
      `  NOW: cancel the subscription (turn off auto-renew) from the app's subscription management or Settings. Waiting ${WAIT_MS / 60_000} minutes.`,
    );
    await waitFor(
      "auto-renew off",
      () => notified("DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_DISABLED") ?? null,
      WAIT_MS,
    );
    check(true, "DID_CHANGE_RENEWAL_STATUS/AUTO_RENEW_DISABLED seen");
    console.info(`  referral: ${referralStatus(clickId)}`);
  }

  await sleep(70_000);
  check(failedEvents() === "0", "the instance processed every Apple notification");
  console.info(
    `\nFOLLOWUP: ORIGINAL_TRANSACTION_ID=${tester.originalTransactionId} SINCE=${new Date(historyFrom).toISOString()}`,
  );
  console.info(
    `\nALL APP STORE CHECKS PASSED (other testers' notifications dropped unread: ${dropped})`,
  );
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
  console.info(
    `  notifications of this purchase: ${tester.notifications.map(describe).join("; ")}`,
  );
} finally {
  following.on = false;
  await follow;
  await browser.close();
}

if (!failed && process.env.RECORD_FIXTURE && RECORD_EVENTS && RECORD_APPLE_API) {
  console.info("\n== recording a replay fixture of the run");
  execFileSync("pnpm", ["exec", "tsx", "test/recorded/record.ts"], {
    stdio: "inherit",
    env: {
      ...process.env,
      PROVIDER: "apple_iap",
      SCENARIO: FOLLOWUP
        ? "Apple App Store followup: prior purchase, then renewals and expiry synced from Notification History"
        : "Apple App Store TestFlight subscription: subscribe, upgrade, downgrade, and turn off auto-renew",
      EVENTS_FILE: RECORD_EVENTS,
      APPLE_API_FILE: RECORD_APPLE_API,
      WEBHOOK_PATH: `${CONVERSION_PATH},${SYNC_PATH}`,
      PARTNER_EMAILS: "ian@example.com",
      LIVE_DATABASE_URL: process.env.RECORD_DATABASE_URL,
      TEST_DATABASE_URL: process.env.RECORD_DATABASE_URL,
      OUT: process.env.RECORD_FIXTURE,
    },
  });
}
if (failed) process.exit(1);
