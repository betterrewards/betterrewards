import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  createGoogleApi,
  isRecord,
  readGoogleEnv,
  records,
  SUBSCRIPTION_NOTIFICATIONS,
  text,
} from "./google";

// Google Play lifecycle against the real app, run by lifecycle.sh. A license tester buys a
// subscription on a device while it runs, and may upgrade it to another tier; Google Play sends
// its real RTDN notifications to the app's topic, and this run pulls them from an end-to-end
// subscription and forwards each one to the instance, as Pub/Sub push would:
//
// - right after each purchase the run reports it as the app does (POST /api/track/conversion
//   with the attribution id and the app's own account id, which Google holds as
//   obfuscatedExternalAccountId): the purchase is attributed to the partner's click
// - an upgrade is a new purchase token linked to the old one: it stays on the same referral,
//   and the replaced purchase's SUBSCRIPTION_EXPIRED does not end it
// - a free trial pays nothing; the converted trial and each renewal (every 5 minutes for test
//   subscriptions) earn 30%
// - a refund with revoke of the latest order before approval (orders.refund?revoke=true) sends
//   SUBSCRIPTION_REVOKED and VOIDED_PURCHASE: its commission is void, whichever comes first
// - then SUBSCRIPTION_EXPIRED: the referral ends
//
// With LIFECYCLE_MODE=reconcile the run takes the path of an app without Pub/Sub instead: the
// notifications only tell the run (standing in for the app) the purchase token, and are not
// forwarded. The app reports the purchase; the reconciliation job ("Sync now") then finds the
// renewal through subscriptionsv2 and a refund without revoke on the order itself (orders.get),
// and reads the cancelled subscription as expired at the period's end, which ends the referral.
//
// LIFECYCLE_MODE=partial: after the purchase the owner refunds part of the order in Play Console
// (the API refunds whole orders only); the reconciliation job must reverse that share of the
// commission, which only the order shows (PARTIALLY_REFUNDED, with its partial refund events).
//
// LIFECYCLE_MODE=chargeback: the purchase is paid with the license tester's "Test card, approves
// then charges back"; the run reports for up to CHARGEBACK_MINUTES every notification Google sends
// (PendingRefundReviewNotification included), the order's state and whether voided purchases
// list it, then syncs once the order says refunded.
//
// LIFECYCLE_MODE=observe measures what reconciliation depends on: the purchase is refunded
// without revoke, and the run reports when Google lists it in voided purchases and whether a
// VOIDED_PURCHASE notification comes (for up to OBSERVE_MINUTES), then syncs once it is listed.
//
// Notifications that are not this run's test purchases (production users, older purchases) are
// acknowledged and dropped unread. With RECORD_EVENTS and RECORD_GOOGLE_API, every forwarded
// delivery and the Play Developer API reads made for it (at that moment: a purchase's state
// changes as it renews) are recorded, and a replay fixture is written at the end
// (RECORD_FIXTURE, see apps/app/test/recorded).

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
type Launcher = { chromium: { launch(options: object): Promise<Browser> } };
const isLauncher = (value: unknown): value is Launcher =>
  isRecord(value) && isRecord(value.chromium);
/** playwright-core, installed by the runner outside the workspace. */
const playwright: unknown = createRequire(
  `${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/node_modules/`,
)("playwright-core");
if (!isLauncher(playwright)) throw new Error("playwright-core is not installed in PLAYWRIGHT_DIR");

const APP = process.env.APP_URL ?? "http://localhost:3400";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8425";
const PG = process.env.POSTGRES_CONTAINER ?? "br-e2e-gp-postgres-1";
const WEBHOOK_TOKEN = process.env.GOOGLE_PLAY_WEBHOOK_TOKEN ?? "";
const SUBSCRIPTION = process.env.GOOGLE_PLAY_RTDN_SUBSCRIPTION?.trim() ?? "";
const PURCHASE_WAIT_MS = Number(process.env.PURCHASE_WAIT_MINUTES ?? "20") * 60_000;
const RECORD_EVENTS = process.env.RECORD_EVENTS ?? "";
const RECORD_GOOGLE_API = process.env.RECORD_GOOGLE_API ?? "";
const API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3";
const RUN = `br-e2e-${Date.now().toString(36)}`;
const OBSERVE = process.env.LIFECYCLE_MODE === "observe";
const RECONCILE = process.env.LIFECYCLE_MODE === "reconcile";
/** Runs where notifications only tell the run the purchase token, and are not forwarded. */
const PARTIAL = process.env.LIFECYCLE_MODE === "partial";
const CHARGEBACK = process.env.LIFECYCLE_MODE === "chargeback";
const RELAY_ONLY = RECONCILE || OBSERVE || PARTIAL || CHARGEBACK;
const CHARGEBACK_MS = Number(process.env.CHARGEBACK_MINUTES ?? "120") * 60_000;
const PARTIAL_WAIT_MS = Number(process.env.PARTIAL_WAIT_MINUTES ?? "30") * 60_000;
const OBSERVE_MS = Number(process.env.OBSERVE_MINUTES ?? "300") * 60_000;
const SYNC_PATH = "job:google-play-sync";
if (!WEBHOOK_TOKEN) throw new Error("GOOGLE_PLAY_WEBHOOK_TOKEN is required");
if (!/^projects\/[^/]+\/subscriptions\/[^/]+$/.test(SUBSCRIPTION)) {
  throw new Error("GOOGLE_PLAY_RTDN_SUBSCRIPTION must be projects/<project>/subscriptions/<id>");
}

const env = readGoogleEnv();
const api = await createGoogleApi(env);
const pkg = encodeURIComponent(env.packageName);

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

/** A JSON response body as a record ({} when it is not an object). */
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

/** A program with a 30% lifetime rate and this hold, and an approved partner in it. */
async function programWithPartner(page: Page, suffix: string, holdDays: number, name: string) {
  const email = `${name.split(" ")[0]?.toLowerCase()}@example.com`;
  await page.goto(`${APP}/admin/programs`);
  await page.click('button:has-text("New program")');
  await field(page, "Name").fill(`${RUN} ${suffix}`);
  await field(page, "Landing page URL").fill("https://www.saas.example.com/");
  await field(page, "Percent").fill("30");
  await field(page, "Pays on").selectOption("lifetime");
  await page.click('summary:has-text("Advanced terms")');
  await field(page, "Hold period (days)").fill(String(holdDays));
  await page.locator('form button[type="submit"]').first().click();
  const programId = await waitFor("program", () =>
    db(`select id from programs where name = '${RUN} ${suffix}'`),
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
  check(Boolean(code), `partner ${name} with code ${code}, hold ${holdDays} days`);
  const click = await body(
    await fetch(`${APP}/api/track/click`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code, url: `https://www.saas.example.com/?via=${code}` }),
    }),
  );
  const clickId = text(click.clickId);
  check(clickId.startsWith("clk_"), `${name}: link click recorded`);
  return { email, clickId };
}

/** Commission rows of the referral created from this click: "kind amount state [reason]". */
const ledgerFor = (clickId: string) =>
  db(
    `select e.kind || ' ' || e.amount || ' ' || e.state || coalesce(' ' || e.void_reason, '') from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${clickId}' order by e.created_at, e.id`,
  )
    .split("\n")
    .filter(Boolean);
const referralStatus = (clickId: string) =>
  db(
    `select coalesce(subscription_status, '-') || ' ' || (subscription_ended_at is not null) from referrals where click_id = '${clickId}'`,
  );

// ---- Recording ------------------------------------------------------------------------------

const record = (file: string, entry: object) => {
  if (file) appendFileSync(file, `${JSON.stringify(entry)}\n`);
};

/** A Play Developer API read, recorded with its time for the replay. */
async function read(path: string) {
  const recordedAt = new Date().toISOString();
  const result = await api.call("GET", `${API_BASE}${path}`);
  record(RECORD_GOOGLE_API, {
    recordedAt,
    method: "GET",
    path,
    status: result.status,
    body: JSON.stringify(result.json),
  });
  return result;
}
const subscriptionPath = (token: string) =>
  `/applications/${pkg}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`;
const orderPath = (orderId: string) => `/applications/${pkg}/orders/${encodeURIComponent(orderId)}`;
const latestOrderOf = (sub: Record<string, unknown>) => {
  const [item] = records(sub.lineItems);
  return text(item?.latestSuccessfulOrderId) || text(sub.latestOrderId);
};

/** The reads processing makes for a purchase token, recorded now; returns the subscription. */
async function readPurchase(token: string) {
  const sub = await read(subscriptionPath(token));
  if (sub.status === 200) {
    const orderId = latestOrderOf(sub.json);
    if (orderId) {
      runOrders.add(orderId);
      await read(orderPath(orderId));
    }
  }
  return sub;
}

/** Posts to the instance and records the delivery. */
async function deliver(path: string, payload: string) {
  const receivedAt = new Date().toISOString();
  record(RECORD_EVENTS, { receivedAt, path, body: payload });
  const query = path === "/api/webhooks/billing/google_play" ? `?token=${WEBHOOK_TOKEN}` : "";
  const response = await fetch(`${APP}${path}${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  return { status: response.status, json: await body(response) };
}

// ---- Buyers and the RTDN relay --------------------------------------------------------------

/** One purchase token of the tester's subscription: the first purchase, then each upgrade. */
type Purchase = { token: string; productId: string };
const buyer = {
  partner: "",
  clickId: "",
  purchases: [] as Purchase[],
  accountIdPresent: undefined as boolean | undefined,
};
const latest = (): Purchase => {
  const purchase = buyer.purchases.at(-1);
  if (!purchase) throw new Error("no purchase yet");
  return purchase;
};
/** Relayed notifications as "<purchase index> <type>". */
const notifications: string[] = [];
/** When each notification first arrived. */
const notifiedAt = new Map<string, number>();
/** The orders of this run's purchases. */
const runOrders = new Set<string>();
const runStart = Date.now();
const relaying = { on: true };
let dropped = 0;

async function relayOnce() {
  const messages = await api.pull(SUBSCRIPTION);
  const ack: string[] = [];
  for (const { ackId, data, envelope } of messages) {
    if (text(data.packageName) !== env.packageName) {
      dropped++;
      ack.push(ackId);
      continue;
    }
    if (isRecord(data.testNotification)) {
      console.info("  (Play Console test notification received)");
      ack.push(ackId);
      continue;
    }
    // Notifications of other kinds (a chargeback's PendingRefundReviewNotification) name an order.
    const known = [
      "subscriptionNotification",
      "voidedPurchaseNotification",
      "oneTimeProductNotification",
      "testNotification",
    ];
    const other = Object.keys(data).find(
      (key) => key.endsWith("Notification") && !known.includes(key),
    );
    if (other) {
      const detail = isRecord(data[other]) ? data[other] : {};
      const ours = runOrders.has(text(detail.orderId));
      if (ours) {
        notifications.push(`other ${other}`);
        notifiedAt.set(`other ${other}`, Date.now());
      }
      console.info(
        `  ${other} for ${ours ? "this run's order" : "another order"}: fields ${Object.keys(detail).join(", ")}; refundReason ${text(detail.refundReason) || "-"}`,
      );
      ack.push(ackId);
      continue;
    }
    const sub = isRecord(data.subscriptionNotification) ? data.subscriptionNotification : null;
    const voided = isRecord(data.voidedPurchaseNotification)
      ? data.voidedPurchaseNotification
      : null;
    const token = text(sub?.purchaseToken ?? voided?.purchaseToken);
    const type = sub
      ? (SUBSCRIPTION_NOTIFICATIONS[text(sub.notificationType)] ?? text(sub.notificationType))
      : voided
        ? "VOIDED_PURCHASE"
        : "OTHER";
    let index = buyer.purchases.findIndex((purchase) => purchase.token === token);

    if (index < 0 && sub && type === "PURCHASED" && buyer.clickId) {
      // This run's purchase: a test purchase started during the run, or an upgrade of one.
      const current = await api.subscription(token);
      const started = current ? Date.parse(text(current.startTime)) : Number.NaN;
      const linked = text(current?.linkedPurchaseToken);
      const isUpgrade = buyer.purchases.some((purchase) => purchase.token === linked);
      const isFirst = buyer.purchases.length === 0 && started >= runStart - 5 * 60_000;
      if (current && isRecord(current.testPurchase) && (isUpgrade || isFirst)) {
        buyer.purchases.push({ token, productId: text(sub.subscriptionId) });
        index = buyer.purchases.length - 1;
      }
    }
    if (index < 0) {
      dropped++;
      ack.push(ackId);
      continue;
    }

    if (RELAY_ONLY && type !== "PURCHASED") {
      notifications.push(`${index} ${type}`);
      notifiedAt.set(`${index} ${type}`, Date.now());
      console.info(`  purchase ${index}: ${type} (not forwarded: an app without Pub/Sub)`);
      ack.push(ackId);
      continue;
    }
    const current = await readPurchase(token);
    if (type === "PURCHASED") {
      // The app reports each purchase right after it, with the attribution id it holds and its
      // own account id, which Google keeps as obfuscatedExternalAccountId.
      const ids = isRecord(current.json.externalAccountIdentifiers)
        ? current.json.externalAccountIdentifiers
        : {};
      const accountId = text(ids.obfuscatedExternalAccountId);
      buyer.accountIdPresent ??= accountId !== "";
      const report = await deliver(
        "/api/track/conversion",
        JSON.stringify({
          platform: "android",
          purchaseToken: token,
          productId: buyer.purchases[index]?.productId,
          attributionId: buyer.clickId,
          ...(accountId ? { externalAccountId: accountId } : {}),
        }),
      );
      console.info(`  purchase ${index}: the app reported it (${report.status})`);
    }
    if (RELAY_ONLY) {
      notifications.push(`${index} ${type}`);
      ack.push(ackId);
      continue;
    }
    const response = await deliver("/api/webhooks/billing/google_play", JSON.stringify(envelope));
    notifications.push(`${index} ${type}`);
    console.info(
      `  purchase ${index} (${buyer.purchases[index]?.productId}): ${type} -> ${response.status}`,
    );
    // Pub/Sub redelivers what is not acknowledged: leave failures to it.
    if (response.status < 500) ack.push(ackId);
  }
  await api.ack(SUBSCRIPTION, ack);
  return messages.length;
}

const relay = (async () => {
  while (relaying.on) {
    try {
      if ((await relayOnce()) === 0) await sleep(3000);
    } catch (error) {
      console.error("  relay:", error instanceof Error ? error.message : String(error));
      await sleep(5000);
    }
  }
})();

const seen = (index: number, type: string) => notifications.includes(`${index} ${type}`);
const ledger = () => ledgerFor(buyer.clickId);
const cancelPath = (purchase: Purchase) =>
  `${api.play}/purchases/subscriptions/${encodeURIComponent(purchase.productId)}/tokens/${encodeURIComponent(purchase.token)}:cancel`;

// ---- The reconciliation job -----------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const isThisRun = (item: Record<string, unknown>) =>
  buyer.purchases.some((purchase) => purchase.token === text(item.purchaseToken));

/** Google's voided purchases of the last week that are this run's, recorded when `keep`. */
async function voidedPurchases(keep: boolean) {
  const now = Date.now();
  const path = `/applications/${pkg}/purchases/voidedpurchases?type=1&startTime=${now - 7 * DAY_MS}&endTime=${now}`;
  const result = await api.call("GET", `${API_BASE}${path}`);
  // Other users' refunds are never recorded.
  const ours = records(result.json.voidedPurchases).filter(isThisRun);
  if (keep) {
    record(RECORD_GOOGLE_API, {
      recordedAt: new Date(now).toISOString(),
      method: "GET",
      path,
      status: result.status,
      body: JSON.stringify({ voidedPurchases: ours }),
    });
  }
  return ours.map((item) => text(item.orderId));
}

const lastSynced = () =>
  db(
    "select coalesce(config->>'lastSyncedAt', '') from billing_provider_configs where provider = 'google_play'",
  );

/**
 * Runs the reconciliation job from the admin page, as the owner's "Sync now" does, after making
 * the subscription due (standing in for the hours between scheduled runs). The reads the job
 * makes are recorded first.
 */
async function syncNow(owner: Page) {
  db(
    "update referrals set next_sync_at = now() where customer_key like 'gplay:%' and next_sync_at is not null",
  );
  await voidedPurchases(true);
  await readPurchase(latest().token);
  // The job reads the order of every pending commission, for refunds shown only there.
  for (const key of db(
    "select payment_key from commission_entries where kind = 'earning' and state = 'pending' and payment_key like 'gplay:%'",
  )
    .split("\n")
    .filter(Boolean)) {
    await read(orderPath(key.slice("gplay:".length)));
  }
  record(RECORD_EVENTS, {
    receivedAt: new Date().toISOString(),
    path: SYNC_PATH,
    body: JSON.stringify({ dueAll: true }),
  });
  const before = lastSynced();
  await owner.goto(`${APP}/admin/google-play`);
  await owner.click('button:has-text("Sync now")');
  await waitFor("the reconciliation job", () => lastSynced() !== before, 60_000);
}

// ---- The run --------------------------------------------------------------------------------

const browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM });
let failed = false;
let cancelled = false;
try {
  step("owner: a 30% lifetime program with a 30-day hold, and a partner");
  db(
    `update settings set business_name = 'Acme', website_url = 'https://www.saas.example.com/', onboarding_completed_at = now()`,
  );
  const owner = await (await browser.newContext({ locale: "en-US" })).newPage();
  await signIn(owner, "owner@acme.example.com");
  const gail = await programWithPartner(owner, "App", 30, "Gail Play");
  buyer.partner = gail.email;

  step(
    RELAY_ONLY
      ? "a license tester buys a subscription in an app that reports purchases without Pub/Sub"
      : "a license tester buys a subscription in the app, then upgrades it",
  );
  // Seek drops what the subscription held from before the run.
  await api.seek(SUBSCRIPTION, new Date());
  buyer.clickId = gail.clickId;
  console.info(
    CHARGEBACK
      ? `  NOW: on a device signed in as a license tester, buy a monthly subscription in ${env.packageName} (for example standard) with "Test card, approves then charges back". Waiting ${PURCHASE_WAIT_MS / 60_000} minutes.`
      : RELAY_ONLY
        ? `  NOW: on a device signed in as a license tester, buy a monthly subscription in ${env.packageName} (for example standard) with a test card that always approves. Waiting ${PURCHASE_WAIT_MS / 60_000} minutes.`
        : `  NOW: on a device signed in as a license tester, buy a monthly subscription in ${env.packageName} (for example standard) with a test card that always approves, then upgrade it to another tier (for example pro). Waiting ${PURCHASE_WAIT_MS / 60_000} minutes.`,
  );
  await waitFor("the purchase", () => buyer.purchases.length > 0, PURCHASE_WAIT_MS);
  check(true, `purchase of ${latest().productId} received through RTDN`);
  check(
    buyer.accountIdPresent,
    "the purchase carries obfuscatedExternalAccountId (the app sets obfuscatedAccountId when it starts the purchase; without it Google Play purchases cannot be attributed)",
  );
  await waitFor("a referral", () =>
    db(`select id from referrals where click_id = '${buyer.clickId}'`),
  );
  check(true, "the purchase is attributed to the partner's click");
  if (CHARGEBACK) {
    const purchase = latest();
    step("a chargeback: what does Google report, and when?");
    const order = latestOrderOf((await api.subscription(purchase.token)) ?? {});
    runOrders.add(order);
    const startedAt = Date.now();
    const after = (time: number) => `${((time - startedAt) / 60_000).toFixed(1)} min`;
    const orderState = async () => {
      const result = await api.call("GET", `${api.play}/orders/${encodeURIComponent(order)}`);
      return result.status === 200 ? text(result.json.state) || "?" : `HTTP ${result.status}`;
    };
    let state = await orderState();
    const timeline = [`order ${state} at ${after(Date.now())}`];
    let refundedAt: number | null = state === "REFUNDED" ? Date.now() : null;
    let listedAt: number | null = null;
    let logged = 0;
    while (
      Date.now() - startedAt < CHARGEBACK_MS &&
      (refundedAt === null || Date.now() - refundedAt < 30 * 60_000)
    ) {
      await sleep(60_000);
      const next = await orderState();
      if (next !== state) {
        state = next;
        timeline.push(`order ${state} at ${after(Date.now())}`);
        console.info(`  the order's state: ${state} after ${after(Date.now())}`);
        if (state === "REFUNDED" && refundedAt === null) refundedAt = Date.now();
      }
      if (listedAt === null && (await voidedPurchases(false)).includes(order)) {
        listedAt = Date.now();
        timeline.push(`voided purchases list it at ${after(listedAt)}`);
        console.info(`  voided purchases list the order after ${after(listedAt)}`);
      }
      for (const name of notifications.slice(logged)) {
        timeline.push(`notification ${name} at ${after(notifiedAt.get(name) ?? Date.now())}`);
      }
      logged = notifications.length;
    }
    const findings = [`Timeline: ${timeline.join("; ")}.`];
    for (const finding of findings) console.info(`  observed: ${finding}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## Google Play: a chargeback\n\n${findings.join("\n\n")}\n`,
      );
    }
    if (state === "REFUNDED") {
      await syncNow(owner);
      await waitFor(
        "the charged-back order's commission to be void",
        () =>
          db(`select state from commission_entries where payment_key = 'gplay:${order}'`) ===
          "void",
        60_000,
      );
      check(true, "once the order says refunded, the reconciliation job voids its commission");
    }
    const cancel = await api.call("POST", cancelPath(purchase));
    cancelled = cancel.status < 300;
  } else if (PARTIAL) {
    const purchase = latest();
    step("a partial refund in Play Console: the reconciliation job reverses its share");
    const order = latestOrderOf((await api.subscription(purchase.token)) ?? {});
    console.info(
      `  NOW: in Play Console, Order management, refund part of the order just bought (not all of it, without removing the entitlement). Waiting ${PARTIAL_WAIT_MS / 60_000} minutes.`,
    );
    const partial = await waitFor(
      "the order to say partially refunded",
      async () => {
        const result = await api.call("GET", `${api.play}/orders/${encodeURIComponent(order)}`);
        return text(result.json.state) === "PARTIALLY_REFUNDED" ? result.json : null;
      },
      PARTIAL_WAIT_MS,
    );
    const history = isRecord(partial.orderHistory) ? partial.orderHistory : {};
    const events = records(history.partialRefundEvents).map((event) => text(event.state));
    check(true, `the order says partially refunded (partial refunds: ${events.join(", ")})`);
    await waitFor(
      "the partial refund to be processed",
      async () => {
        const result = await api.call("GET", `${api.play}/orders/${encodeURIComponent(order)}`);
        const done = isRecord(result.json.orderHistory) ? result.json.orderHistory : {};
        return records(done.partialRefundEvents).some(
          (event) => text(event.state) === "PROCESSED_SUCCESSFULLY",
        );
      },
      PARTIAL_WAIT_MS,
    );
    const before = ledger();
    await syncNow(owner);
    await waitFor(
      "the partial refund's reversal",
      () => ledger().some((row) => row.startsWith("reversal ")),
      60_000,
    );
    const rows = ledger();
    const earned = Number(/^earning (\d+)/.exec(before[0] ?? "")?.[1] ?? 0);
    const reversed = rows
      .filter((row) => row.startsWith("reversal "))
      .reduce((sum, row) => sum - Number(row.split(" ")[1]), 0);
    check(
      reversed > 0 && reversed < earned && rows[0]?.endsWith(" pending"),
      `the commission keeps what was not refunded (${rows.join(", ")})`,
    );
    const cancel = await api.call("POST", cancelPath(purchase));
    cancelled = cancel.status < 300;
  } else if (OBSERVE) {
    const purchase = latest();
    step("a refund without revoke: when does Google report it?");
    const order = latestOrderOf((await api.subscription(purchase.token)) ?? {});
    const refund = await api.call("POST", `${api.play}/orders/${encodeURIComponent(order)}:refund`);
    check(
      refund.status < 300,
      `order refunded without revoke (${refund.status} ${refund.message})`,
    );
    const refundedAt = Date.now();
    const after = (time: number) => `${((time - refundedAt) / 60_000).toFixed(1)} min`;
    let listedAt: number | null = null;
    let lastReport = refundedAt;
    const notified = () => notifiedAt.get("0 VOIDED_PURCHASE") ?? null;
    // orders.get: does the order itself say it was refunded, and when?
    const orderState = async () => {
      const result = await api.call("GET", `${api.play}/orders/${encodeURIComponent(order)}`);
      return result.status === 200 ? text(result.json.state) || "?" : `HTTP ${result.status}`;
    };
    const states: string[] = [];
    let state = await orderState();
    states.push(`${state} at ${after(Date.now())}`);
    console.info(`  the order's state: ${state}`);
    let refundedStateAt: number | null = state === "REFUNDED" ? Date.now() : null;
    // Once the order says refunded, the list and the notification get an hour more.
    const waiting = () =>
      refundedStateAt === null ||
      ((listedAt === null || notified() === null) && Date.now() - refundedStateAt < 60 * 60_000);
    while (Date.now() - refundedAt < OBSERVE_MS && waiting()) {
      await sleep(60_000);
      const next = await orderState();
      if (next !== state) {
        state = next;
        states.push(`${state} at ${after(Date.now())}`);
        console.info(`  the order's state: ${state} after ${after(Date.now())}`);
      }
      if (refundedStateAt === null && state === "REFUNDED") refundedStateAt = Date.now();
      if (listedAt === null && (await voidedPurchases(false)).includes(order)) {
        listedAt = Date.now();
        console.info(`  voided purchases lists the refund after ${after(listedAt)}`);
      }
      if (Date.now() - lastReport > 15 * 60_000) {
        lastReport = Date.now();
        console.info(
          `  still waiting after ${after(lastReport)}: state ${state}, listed ${listedAt !== null}, notified ${notified() !== null}`,
        );
      }
    }
    const notifiedTime = notified();
    const findings = [
      `The order's state (orders.get): ${states.join(", then ")}.`,
      listedAt !== null
        ? `Voided purchases listed the refund ${after(listedAt)} after it.`
        : `Voided purchases did not list the refund within ${OBSERVE_MS / 60_000} minutes.`,
      notifiedTime !== null
        ? `A VOIDED_PURCHASE notification came ${after(notifiedTime)} after it.`
        : `No VOIDED_PURCHASE notification came within ${OBSERVE_MS / 60_000} minutes.`,
    ];
    for (const finding of findings) console.info(`  observed: ${finding}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## Google Play: a refund without revoke\n\n${findings.join("\n\n")}\n`,
      );
    }
    if (listedAt !== null) {
      await syncNow(owner);
      await waitFor(
        "the refunded order's commission to be void",
        () =>
          db(
            `select state || ' ' || coalesce(void_reason, '') from commission_entries where payment_key = 'gplay:${order}'`,
          ) === "void google_play_voided",
        60_000,
      );
      check(true, "once listed, the reconciliation job voids the refunded order's commission");
    }
  } else if (RECONCILE) {
    const purchase = latest();
    const firstOrder = latestOrderOf((await api.subscription(purchase.token)) ?? {});
    step("the reconciliation job finds the renewal the notification would have announced");
    await waitFor(
      "the subscription to renew",
      async () => latestOrderOf((await api.subscription(purchase.token)) ?? {}) !== firstOrder,
      10 * 60_000,
    );
    const before = ledger().length;
    await syncNow(owner);
    await waitFor("the renewal's commission", () => ledger().length > before, 60_000);
    const rows = ledger();
    check(
      rows.every((row) => /^earning [1-9]\d* pending$/.test(row)),
      `the renewal earns through the reconciliation job (${rows.join(", ")})`,
    );

    // A refund without revoke shows only on the order (orders.get says REFUNDED at once): in
    // live runs voided purchases had not listed one hours later, and no notification came.
    step("the reconciliation job finds a refund without revoke on the order");
    const refundOrder = latestOrderOf((await api.subscription(purchase.token)) ?? {});
    const refund = await api.call(
      "POST",
      `${api.play}/orders/${encodeURIComponent(refundOrder)}:refund`,
    );
    check(
      refund.status < 300,
      `order refunded without revoke (${refund.status} ${refund.message})`,
    );
    await waitFor(
      "the order to say refunded",
      async () =>
        text(
          (await api.call("GET", `${api.play}/orders/${encodeURIComponent(refundOrder)}`)).json
            .state,
        ) === "REFUNDED",
      5 * 60_000,
    );
    await syncNow(owner);
    await waitFor(
      "the refunded order's commission to be void",
      () => ledger().some((row) => row.endsWith(" void google_play_refunded")),
      60_000,
    );
    const afterRefund = ledger();
    check(
      afterRefund.filter((row) => row.includes(" void ")).length === 1,
      `the refunded order's commission is void, the others stay (${afterRefund.join(", ")})`,
    );
    check(
      referralStatus(buyer.clickId) === "active false",
      `the subscription goes on after a refund without revoke (${referralStatus(buyer.clickId)})`,
    );

    step("the reconciliation job reads a cancelled subscription as expired at the period's end");
    const cancel = await api.call("POST", cancelPath(purchase));
    cancelled = cancel.status < 300;
    check(cancelled, `subscription cancelled (${cancel.status} ${cancel.message})`);
    await waitFor(
      "the subscription to expire",
      async () =>
        text((await api.subscription(purchase.token))?.subscriptionState) ===
        "SUBSCRIPTION_STATE_EXPIRED",
      10 * 60_000,
    );
    await syncNow(owner);
    await waitFor(
      "the referral to end",
      () => referralStatus(buyer.clickId).endsWith(" true"),
      60_000,
    );
    check(true, `the referral ends (${referralStatus(buyer.clickId)})`);
  } else {
    await waitFor("an upgrade", () => buyer.purchases.length > 1, 5 * 60_000).catch(() => null);
    if (buyer.purchases.length > 1) {
      const upgrade = latest();
      check(true, `upgrade to ${upgrade.productId}: a new purchase token linked to the first`);
      await waitFor(
        "the upgrade's report",
        () =>
          db(`select customer_key from referrals where click_id = '${buyer.clickId}'`) ===
          `gplay:${upgrade.token}`,
        60_000,
      );
      check(
        db(`select count(*) from referrals where click_id = '${buyer.clickId}'`) === "1",
        "the upgrade stays on the same referral, which now follows the new token",
      );
      await waitFor("the replaced purchase's EXPIRED", () => seen(0, "EXPIRED"), 6 * 60_000);
      await sleep(5000);
      check(
        referralStatus(buyer.clickId) === "active false",
        `the replaced purchase's SUBSCRIPTION_EXPIRED does not end the referral (${referralStatus(buyer.clickId)})`,
      );
    } else {
      console.info("  (no upgrade within 5 minutes: continuing with the one purchase)");
    }

    step("each paid period earns 30%; test subscriptions renew every 5 minutes");
    // A first order inside a free trial pays nothing; the converted trial and renewals pay.
    await waitFor("two paid periods", () => ledger().length >= 2, 20 * 60_000);
    const rows = ledger();
    check(
      rows.every((row) => /^earning [1-9]\d* pending$/.test(row)),
      `each paid period earns a pending commission (${rows.join(", ")})`,
    );

    // A refund without revoke sent no notification within 10 minutes in a live run; with revoke,
    // Google sends SUBSCRIPTION_REVOKED, VOIDED_PURCHASE and SUBSCRIPTION_EXPIRED within seconds.
    step("a refund with revoke of the latest order before approval voids its commission");
    const purchase = latest();
    const index = buyer.purchases.length - 1;
    const refundOrder = latestOrderOf((await api.subscription(purchase.token)) ?? {});
    const refund = await api.call(
      "POST",
      `${api.play}/orders/${encodeURIComponent(refundOrder)}:refund?revoke=true`,
    );
    cancelled = refund.status < 300;
    check(
      cancelled,
      `order refunded and revoked through the API (${refund.status} ${refund.message})`,
    );
    await waitFor("SUBSCRIPTION_REVOKED", () => seen(index, "REVOKED"), 10 * 60_000);
    await waitFor(
      "the revoked order's commission to be void",
      () => ledger().some((row) => row.includes(" void ")),
      60_000,
    );
    const afterRefund = ledger();
    check(
      afterRefund.filter((row) => row.includes(" void ")).length === 1,
      `the revoked order's commission is void, the others stay (${afterRefund.join(", ")})`,
    );

    step("the revoked subscription ends: Google follows SUBSCRIPTION_REVOKED with EXPIRED");
    await waitFor("SUBSCRIPTION_EXPIRED", () => seen(index, "EXPIRED"), 6 * 60_000);
    await waitFor(
      "the referral to end",
      () => referralStatus(buyer.clickId).endsWith(" true"),
      60_000,
    );
    check(true, `the referral ends (${referralStatus(buyer.clickId)})`);
  }
  check(
    db(
      "select count(*) from billing_provider_events where provider = 'google_play' and status = 'failed'",
    ) === "0",
    "no Google Play delivery failed",
  );
  console.info(`\nALL GOOGLE PLAY CHECKS PASSED (other notifications dropped unread: ${dropped})`);
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
  console.error(`\n-- notifications relayed\n${notifications.join("\n")}`);
  console.error(
    `\n-- Google Play events\n${db("select event_type || ' ' || status || ' ' || coalesce(outcome::text, '') || ' ' || coalesce(error, '') from billing_provider_events where provider = 'google_play' order by received_at")}`,
  );
  console.error(`-- commissions: ${ledger().join(", ")}`);
} finally {
  relaying.on = false;
  await relay;
  await browser.close();
  // Leave nothing renewing on the tester's account.
  const purchase = buyer.purchases.at(-1);
  if (purchase && !cancelled) await api.call("POST", cancelPath(purchase));
}

if (!failed && !OBSERVE && !CHARGEBACK && process.env.RECORD_FIXTURE) {
  console.info("\n== recording a replay fixture of the run");
  execFileSync("pnpm", ["exec", "tsx", "test/recorded/record.ts"], {
    stdio: "inherit",
    env: {
      ...process.env,
      PROVIDER: "google_play",
      SCENARIO: PARTIAL
        ? "Google Play without Pub/Sub: app report, then a partial refund in Play Console, which the reconciliation job reverses the share of"
        : RECONCILE
          ? "Google Play without Pub/Sub: app report, then the reconciliation job finds a renewal, a refund without revoke on the order, and a cancelled subscription's end"
          : "Google Play test subscription bought on a device: app report, upgrade, renewals, a refund with revoke before approval",
      EVENTS_FILE: RECORD_EVENTS,
      GOOGLE_API_FILE: RECORD_GOOGLE_API,
      WEBHOOK_PATH: `/api/webhooks/billing/google_play,/api/track/conversion,${SYNC_PATH}`,
      PARTNER_EMAILS: buyer.partner,
      LIVE_DATABASE_URL: process.env.RECORD_DATABASE_URL,
      TEST_DATABASE_URL: process.env.RECORD_DATABASE_URL,
      OUT: process.env.RECORD_FIXTURE,
    },
  });
}
process.exit(failed ? 1 : 0);
