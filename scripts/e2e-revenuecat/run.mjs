// End-to-end RevenueCat path against a real RevenueCat project and its Test Store. RevenueCat
// sends its real webhooks to the instance through a public tunnel (see ci.sh).
//
// TASK=check (a few minutes, on pushes) stops after the first purchases:
//
// - a link click and a code typed in the app ("Have a code?") are both written to the
//   subscriber as betterrewards_referral, as the SDK does
// - Test Store purchases send INITIAL_PURCHASE: each is attributed and earns a commission
//
// TASK=lifecycle (the default, about 35 minutes, weekly and on demand) goes on:
//
// - Test Store renews monthly subscriptions every 5 minutes: RENEWAL earns again
// - after a few renewals Test Store expires the subscription: EXPIRATION ends the referral,
//   and its last RENEWAL, delivered after the EXPIRATION, does not reopen it
//
// Test Store has no free trials, refunds or cancellations, so those run on RevenueCat Web Billing
// in sandbox (REVENUECAT_WEB_PURCHASE_LINK, a product with a free trial), while Test Store renews:
//
// - a sandbox purchase through the Web Purchase Link starts a 5-minute free trial:
//   INITIAL_PURCHASE ($0, TRIAL) attributes the buyer but earns nothing
// - the trial converts: the first paid RENEWAL earns
// - a refund through API v2 before approval (CANCELLATION, CUSTOMER_SUPPORT) voids it
// - a refund after approval (a program with no hold) leaves the approved commission unchanged (Q4)
// - a trial cancelled through API v2 is never charged: EXPIRATION ends it without a commission
//
// Without REVENUECAT_WEB_PURCHASE_LINK the Web Billing steps are skipped. See README.md.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/node_modules/`);
const { chromium } = require("playwright-core");

const APP = process.env.APP_URL ?? "http://localhost:3300";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8325";
const PG = process.env.POSTGRES_CONTAINER ?? "br-e2e-rc-postgres-1";
const TUNNEL = process.env.TUNNEL_URL ?? "";
const PUBLIC_KEY = process.env.REVENUECAT_TEST_PUBLIC_API_KEY ?? "";
const SECRET_KEY = process.env.REVENUECAT_V2_SECRET_KEY ?? "";
const PROJECT = process.env.REVENUECAT_PROJECT_ID ?? "";
const WEBHOOK_SECRET = process.env.REVENUECAT_WEBHOOK_SECRET ?? "";
const PRODUCT = process.env.REVENUECAT_TEST_PRODUCT_ID ?? "monthly";
/** Sandbox Web Purchase Link of a Web Billing offering whose product has a free trial. */
const WEB_LINK = (process.env.REVENUECAT_WEB_PURCHASE_LINK ?? "").replace(/\/+$/, "");
const TASK = process.env.TASK || "lifecycle";
if (TASK !== "check" && TASK !== "lifecycle") throw new Error(`TASK must be check or lifecycle`);
/** The renewals, expiry and Web Billing steps, which wait on RevenueCat's clocks. */
const LIFECYCLE = TASK === "lifecycle";
/** Web Billing trials and refunds run within a lifecycle, when a Web Purchase Link is set. */
const WEB = LIFECYCLE && Boolean(WEB_LINK);
const RUN = `br-e2e-${Date.now().toString(36)}`;
for (const [name, value] of Object.entries({
  TUNNEL,
  PUBLIC_KEY,
  SECRET_KEY,
  PROJECT,
  WEBHOOK_SECRET,
})) {
  if (!value) throw new Error(`${name} is required`);
}

const db = (query) =>
  execFileSync(
    "docker",
    ["exec", PG, "psql", "-U", "betterrewards", "-d", "betterrewards", "-tAc", query],
    { env: process.env },
  )
    .toString()
    .trim();

const check = (cond, message) => {
  if (!cond) throw new Error(`FAILED: ${message}`);
  console.info(`  ok: ${message}`);
};
const step = (name) => console.info(`\n== ${name}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(what, fn, timeoutMs = 180_000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(5000);
  }
}

/** RevenueCat REST v1 with the Test Store public key, as the SDK calls it. */
async function rcV1(method, path, body) {
  const response = await fetch(`https://api.revenuecat.com/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${PUBLIC_KEY}`,
      "x-platform": "ios",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`RevenueCat ${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

/** RevenueCat API v2 with the project's secret key. */
async function rcV2(method, path, body) {
  const response = await fetch(`https://api.revenuecat.com/v2/projects/${PROJECT}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${SECRET_KEY}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`RevenueCat v2 ${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function mailTo(to, after, subject) {
  return waitFor(`mail to ${to} (${subject})`, async () => {
    const list = await (
      await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)
    ).json();
    const message = list.messages?.find(
      (m) => new Date(m.Created) > after && subject.test(m.Subject),
    );
    return message ? (await fetch(`${MAIL}/api/v1/message/${message.ID}`)).json() : null;
  });
}

async function signIn(page, email) {
  const started = new Date();
  await page.goto(`${APP}/login`);
  await page.fill("#email", email);
  await page.click('button[type="submit"]');
  await page.waitForSelector("text=/Check your inbox/");
  const mail = await mailTo(email, started, /sign[- ]in/i);
  await page.goto(mail.Text.match(/https?:\/\/\S+/)[0]);
  await page.waitForLoadState("networkidle");
  check(true, `${email} signed in`);
}

/** The input of a kit `Field`: the first control next to the label with this exact text. */
const field = (page, label) =>
  page
    .locator(
      `xpath=(//label[normalize-space()="${label}"]/..//*[self::input or self::select or self::textarea])[1]`,
    )
    .first();

/** Test Store subscribers this run created, removed at the end when the key allows it. */
const subscribers = [];
let webhookId = "";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
/** The owner page, once open: printed when a run fails. */
let owner;

/** A Test Store subscriber with betterrewards_referral set, then a purchase of PRODUCT. */
async function subscribe(label, attributionId) {
  const appUserId = `${RUN}-${label}`;
  subscribers.push(appUserId);
  await rcV1("GET", `/subscribers/${encodeURIComponent(appUserId)}`);
  await rcV1("POST", `/subscribers/${encodeURIComponent(appUserId)}/attributes`, {
    attributes: { betterrewards_referral: { value: attributionId } },
  });
  // Test Store only accepts tokens shaped like the SDK's ("test_…").
  const fetchToken = `test_br_${label}_${randomBytes(8).toString("hex")}`;
  const receipt = await rcV1("POST", "/receipts", {
    app_user_id: appUserId,
    fetch_token: fetchToken,
    product_id: PRODUCT,
    price: 10,
    currency: "USD",
  });
  const sub = receipt?.subscriber?.subscriptions?.[PRODUCT];
  if (!sub || sub.store !== "test_store")
    throw new Error(`no Test Store subscription for ${label}`);
  return { appUserId, attributionId };
}

/** Commission rows of the referral created from this attribution id: "kind amount state [reason]". */
const ledgerFor = (attributionId) =>
  db(
    `select e.kind || ' ' || e.amount || ' ' || e.state || coalesce(' ' || e.void_reason, '') from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${attributionId}' order by e.created_at, e.id`,
  )
    .split("\n")
    .filter(Boolean);

const referralOf = (attributionId) =>
  db(`select id from referrals where click_id = '${attributionId}'`);
/** Processed RevenueCat events of a referral matching a SQL condition. */
const eventCount = (referralId, where) =>
  Number(
    db(
      `select count(*) from billing_provider_events where provider = 'revenuecat' and status = 'processed' and outcome->>'referralId' = '${referralId}' and ${where}`,
    ),
  );
/** Event types RevenueCat sent for the subscription that started with this referral's purchase. */
const subscriptionEvents = (referralId) =>
  db(
    `select string_agg(event_type, ',' order by received_at) from billing_provider_events where provider = 'revenuecat' and original_transaction_id in (select original_transaction_id from billing_provider_events where provider = 'revenuecat' and outcome->>'referralId' = '${referralId}')`,
  ).split(",");

/** Pages the Web Billing purchases ran in, printed when a run fails. */
const webPages = [];

/**
 * Buys the Web Billing product through the sandbox Web Purchase Link, as a customer would: email,
 * then a Stripe test card in Stripe's payment form. The attribution id is set on the customer
 * first, as the SDK does.
 */
async function buyOnWeb(label, attributionId) {
  const appUserId = `${RUN}-web-${label}`;
  subscribers.push(appUserId);
  await rcV1("GET", `/subscribers/${encodeURIComponent(appUserId)}`);
  await rcV1("POST", `/subscribers/${encodeURIComponent(appUserId)}/attributes`, {
    attributes: { betterrewards_referral: { value: attributionId } },
  });
  const email = `${appUserId}@example.com`;
  const page = await (await browser.newContext({ locale: "en-US" })).newPage();
  webPages.push({ label, page });
  await page.goto(
    `${WEB_LINK}/${encodeURIComponent(appUserId)}?email=${encodeURIComponent(email)}`,
  );
  await page.waitForLoadState("networkidle");

  // The link opens on its package selection page, even for an offering with a single package:
  // each package is a button ("E2E Monthly subscription ($9.99)") that opens the checkout.
  const pkg = page.getByRole("button", { name: /subscription/i }).first();
  if (await pkg.isVisible().catch(() => false)) {
    await pkg.click();
    await page.waitForURL(/\/checkout/, { timeout: 30_000 });
    await page.waitForLoadState("networkidle");
  }

  // The email comes from the link; ask for it only if the checkout still does.
  const emailInput = page.locator('input[type="email"], input[name="email"]').first();
  if (await emailInput.isVisible().catch(() => false)) {
    if (!(await emailInput.inputValue())) await emailInput.fill(email);
    const next = page.getByRole("button", { name: /continue|next/i }).first();
    if (await next.isVisible().catch(() => false)) await next.click();
  }

  // Stripe draws the card form in an iframe.
  const cardFrame = await waitFor(
    "Stripe's card form",
    async () => {
      for (const frame of page.frames()) {
        const number = frame.locator('input[name="number"], input[autocomplete="cc-number"]');
        if (await number.count().catch(() => 0)) return frame;
      }
      return null;
    },
    60_000,
  );
  const fill = async (selector, value) => {
    const input = cardFrame.locator(selector).first();
    if (await input.count()) await input.fill(value);
  };
  await fill('input[name="number"], input[autocomplete="cc-number"]', "4242424242424242");
  await fill('input[name="expiry"], input[autocomplete="cc-exp"]', "12 / 34");
  await fill('input[name="cvc"], input[autocomplete="cc-csc"]', "123");
  const country = cardFrame.locator('select[name="country"]').first();
  if (await country.count()) await country.selectOption("US").catch(() => {});
  await fill('input[name="postalCode"], input[autocomplete="postal-code"]', "94107");
  await page
    .getByRole("button", { name: /start|trial|pay|subscribe|purchase|confirm/i })
    .last()
    .click();
  return { appUserId, attributionId, page };
}

/** The customer's Web Billing subscription id, through API v2. */
async function webSubscriptionId(appUserId) {
  const list = await rcV2("GET", `/customers/${encodeURIComponent(appUserId)}/subscriptions`);
  const sub = (list.items ?? []).find((item) => item.store === "rc_billing") ?? list.items?.[0];
  if (!sub?.id) throw new Error(`no Web Billing subscription for ${appUserId}`);
  return sub.id;
}

try {
  owner = await (await browser.newContext({ locale: "en-US" })).newPage();

  step("owner: a 30% lifetime program with a 30-day hold, and a partner");
  db(
    `update settings set business_name = 'Acme', website_url = 'https://www.saas.example.com/', onboarding_completed_at = now()`,
  );
  await signIn(owner, "owner@acme.example.com");
  await owner.goto(`${APP}/admin/programs`);
  await owner.click('button:has-text("New program")');
  await field(owner, "Name").fill(`${RUN} App`);
  await field(owner, "Landing page URL").fill("https://www.saas.example.com/");
  await field(owner, "Percent").fill("30");
  await field(owner, "Pays on").selectOption("lifetime");
  await owner.click('summary:has-text("Advanced terms")');
  await field(owner, "Hold period (days)").fill("30");
  await owner.locator('form button[type="submit"]').first().click();
  const programId = await waitFor("program", () =>
    db(`select id from programs where name = '${RUN} App'`),
  );
  await owner.goto(`${APP}/admin/partners`);
  await owner.click('button:has-text("Add partner")');
  await owner.fill("#p-name", "Remy Revenue");
  await owner.fill("#p-email", "remy@example.com");
  await owner.selectOption("#p-program", programId);
  await owner.locator('form button[type="submit"]').first().click();
  const partnerId = await waitFor("partner", () =>
    db(
      `select id from partners where email = 'remy@example.com' and program_id = '${programId}' and status = 'approved'`,
    ),
  );
  const code = db(`select code from referral_codes where partner_id = '${partnerId}' limit 1`);
  check(Boolean(code), `partner Remy with code ${code}`);

  // Commissions under a program with no hold are approved by the next scheduled run (every
  // minute here), for the refund after approval.
  let ivyCode = "";
  if (WEB) {
    await owner.goto(`${APP}/admin/programs`);
    await owner.click('button:has-text("New program")');
    await field(owner, "Name").fill(`${RUN} App instant`);
    await field(owner, "Landing page URL").fill("https://www.saas.example.com/");
    await field(owner, "Percent").fill("30");
    await field(owner, "Pays on").selectOption("lifetime");
    await owner.click('summary:has-text("Advanced terms")');
    await field(owner, "Hold period (days)").fill("0");
    await owner.locator('form button[type="submit"]').first().click();
    const instantId = await waitFor("program with no hold", () =>
      db(`select id from programs where name = '${RUN} App instant'`),
    );
    await owner.goto(`${APP}/admin/partners`);
    await owner.click('button:has-text("Add partner")');
    await owner.fill("#p-name", "Ivy Instant");
    await owner.fill("#p-email", "ivy@example.com");
    await owner.selectOption("#p-program", instantId);
    await owner.locator('form button[type="submit"]').first().click();
    const ivyId = await waitFor("partner Ivy", () =>
      db(
        `select id from partners where email = 'ivy@example.com' and program_id = '${instantId}' and status = 'approved'`,
      ),
    );
    ivyCode = db(`select code from referral_codes where partner_id = '${ivyId}' limit 1`);
    check(Boolean(ivyCode), `partner Ivy with code ${ivyCode}, in a program with no hold`);
  }

  step("RevenueCat: a webhook integration to this instance");
  const webhook = await rcV2("POST", "/integrations/webhooks", {
    name: RUN,
    url: `${TUNNEL}/api/webhooks/billing/revenuecat`,
    authorization_header: `Bearer ${WEBHOOK_SECRET}`,
    environment: "sandbox",
  });
  webhookId = webhook.id;
  check(Boolean(webhookId), "webhook integration created through API v2");

  step("attribution: a link click and a code typed in the app");
  const click = await (
    await fetch(`${APP}/api/track/click`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code, url: `https://www.saas.example.com/?via=${code}` }),
    })
  ).json();
  check(String(click.clickId ?? "").startsWith("clk_"), "link click recorded");
  const typed = await (
    await fetch(`${APP}/api/track/attribution`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code }),
    })
  ).json();
  check(
    String(typed.attributionId ?? "").startsWith("clk_"),
    "typed code exchanged for an attribution id",
  );
  check(
    db(`select source from clicks where id = '${typed.attributionId}'`) === "code",
    "the typed code is recorded as a code, outside the link click funnel",
  );

  step("Test Store purchases: INITIAL_PURCHASE attributes and earns");
  const purchasedAt = Date.now();
  const linkBuyer = await subscribe("link", click.clickId);
  const codeBuyer = await subscribe("code", typed.attributionId);
  const buyers = [
    { label: "link click", buyer: linkBuyer },
    { label: "typed code", buyer: codeBuyer },
  ];
  for (const { label, buyer } of buyers) {
    await waitFor(
      `INITIAL_PURCHASE for the ${label}`,
      () => ledgerFor(buyer.attributionId).length > 0,
    );
    const [row] = ledgerFor(buyer.attributionId);
    const revenue = Number(
      db(
        `select e.commissionable_revenue from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${buyer.attributionId}' order by e.created_at limit 1`,
      ),
    );
    check(
      revenue > 0 && row === `earning ${Math.floor((revenue * 3000) / 10_000)} pending`,
      `${label}: attributed to Remy, 30% commission pending (${row} on ${revenue})`,
    );
  }
  check(
    db(`select count(*) from referrals where partner_id = '${partnerId}'`) === "2",
    "two referrals for Remy, one per buyer",
  );

  if (!LIFECYCLE) {
    console.info("\n== renewals, expiry and Web Billing skipped: TASK=check");
  } else {
    /** Clicks a partner's link, as the visitor does before buying on the web. */
    const clickFor = async (partnerCode) => {
      const response = await fetch(`${APP}/api/track/click`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
        body: JSON.stringify({
          code: partnerCode,
          url: `https://www.saas.example.com/?via=${partnerCode}`,
        }),
      });
      const { clickId } = await response.json();
      if (!String(clickId ?? "").startsWith("clk_")) throw new Error(`no click for ${partnerCode}`);
      return clickId;
    };
    /** Web Billing buyers, bought while Test Store renews. */
    const web = {};
    if (WEB) {
      step("Web Billing sandbox: a free trial starts with a $0 INITIAL_PURCHASE");
      web.refunded = await buyOnWeb("refund", await clickFor(code));
      web.cancelled = await buyOnWeb("cancel", await clickFor(code));
      web.approved = await buyOnWeb("approved", await clickFor(ivyCode));
      for (const [label, buyer] of Object.entries(web)) {
        const referralId = await waitFor(
          `INITIAL_PURCHASE for the ${label} buyer`,
          () => {
            const id = referralOf(buyer.attributionId);
            return id && eventCount(id, "event_type = 'INITIAL_PURCHASE'") > 0 ? id : "";
          },
          240_000,
        );
        buyer.referralId = referralId;
        check(
          eventCount(
            referralId,
            "outcome->>'reason' = 'nothing_paid' and outcome->>'periodType' = 'TRIAL'",
          ) === 1 && ledgerFor(buyer.attributionId).length === 0,
          `${label}: the trial is attributed but earns nothing`,
        );
      }

      step("Web Billing: a trial cancelled through API v2 is not charged");
      await rcV2(
        "POST",
        `/subscriptions/${await webSubscriptionId(web.cancelled.appUserId)}/actions/cancel`,
      );
      check(true, "trial cancelled through API v2");
    } else {
      console.info(
        "\n== Web Billing steps skipped: REVENUECAT_WEB_PURCHASE_LINK is not set (trials and refunds)",
      );
    }

    step("Test Store renews every 5 minutes: RENEWAL earns again");
    for (const { label, buyer } of buyers) {
      await waitFor(
        `a RENEWAL for the ${label}`,
        () => ledgerFor(buyer.attributionId).length >= 2,
        12 * 60_000,
      );
      check(true, `${label}: the renewal earns a second commission, without the device`);
    }

    if (WEB) {
      step("Web Billing: the trial converts, and the first paid RENEWAL earns");
      for (const label of ["refunded", "approved"]) {
        const buyer = web[label];
        await waitFor(
          `the ${label} buyer's trial to convert`,
          () => ledgerFor(buyer.attributionId).length > 0,
          12 * 60_000,
        );
        const [row] = ledgerFor(buyer.attributionId);
        // Ivy's program has no hold: the approval job may approve her commission at once.
        check(
          (label === "approved"
            ? /^earning [1-9]\d* (pending|approved)$/
            : /^earning [1-9]\d* pending$/
          ).test(row),
          `${label}: the first paid period earns 30% (${row})`,
        );
      }

      step("Web Billing: a refund before approval voids the commission");
      await rcV2(
        "POST",
        `/subscriptions/${await webSubscriptionId(web.refunded.appUserId)}/actions/refund`,
      );
      await waitFor(
        "the refund's CANCELLATION",
        () => ledgerFor(web.refunded.attributionId).at(-1)?.endsWith(" void revenuecat_refund"),
        10 * 60_000,
      );
      const refundedRows = ledgerFor(web.refunded.attributionId);
      check(
        refundedRows.slice(0, -1).every((row) => row.endsWith(" pending")),
        `the refunded payment's commission is void, earlier ones stay (${refundedRows.join(", ")})`,
      );

      step("Web Billing: a refund after approval leaves the commission (decision Q4)");
      await waitFor(
        "Ivy's commission approved",
        () => ledgerFor(web.approved.attributionId)[0]?.endsWith(" approved"),
        5 * 60_000,
      );
      const approvedBefore = ledgerFor(web.approved.attributionId);
      await rcV2(
        "POST",
        `/subscriptions/${await webSubscriptionId(web.approved.appUserId)}/actions/refund`,
      );
      await waitFor(
        "the refund's CANCELLATION",
        () => subscriptionEvents(web.approved.referralId).includes("CANCELLATION"),
        10 * 60_000,
      );
      await sleep(15_000);
      const approvedAfter = ledgerFor(web.approved.attributionId);
      check(
        approvedAfter.length === approvedBefore.length &&
          approvedAfter.every((row) => !row.startsWith("reversal") && !row.includes(" void")),
        `the approved commission is unchanged (${approvedAfter.join(", ")})`,
      );

      step("Web Billing: the cancelled trial ends without a payment");
      await waitFor(
        "EXPIRATION of the cancelled trial",
        () => eventCount(web.cancelled.referralId, "event_type = 'EXPIRATION'") > 0,
        10 * 60_000,
      );
      const cancelledEvents = subscriptionEvents(web.cancelled.referralId);
      check(
        db(`select subscription_status from referrals where id = '${web.cancelled.referralId}'`) ===
          "expired" &&
          ledgerFor(web.cancelled.attributionId).length === 0 &&
          !cancelledEvents.includes("RENEWAL"),
        `no RENEWAL and no commission; the referral ends (${cancelledEvents.join(", ")})`,
      );
    }

    step("Test Store lets the subscription lapse: EXPIRATION ends the referral");
    // Test Store renews a few times, then expires the subscription. It delivers the last RENEWAL
    // after the EXPIRATION, which must still earn but not reopen the subscription.
    const deadline = purchasedAt + 45 * 60_000;
    for (const { label, buyer } of buyers) {
      const referralId = referralOf(buyer.attributionId);
      await waitFor(
        `EXPIRATION for the ${label}`,
        () => eventCount(referralId, "event_type = 'EXPIRATION'") > 0,
        Math.max(60_000, deadline - Date.now()),
      );
    }
    await sleep(90_000);
    for (const { label, buyer } of buyers) {
      const referralId = referralOf(buyer.attributionId);
      const rows = ledgerFor(buyer.attributionId);
      const earned = eventCount(referralId, "outcome->>'result' = 'earned'");
      const renewals = eventCount(referralId, "event_type = 'RENEWAL'");
      check(
        db(`select subscription_status from referrals where id = '${referralId}'`) === "expired",
        `${label}: the referral ends, and the late last RENEWAL does not reopen it`,
      );
      check(
        renewals >= 2 &&
          rows.length === earned &&
          rows.length === 1 + renewals &&
          rows.every((row) => row.startsWith("earning ") && row.endsWith(" pending")),
        `${label}: one commission for the first payment and each of ${renewals} renewals`,
      );
    }
  }

  check(
    db(
      "select count(*) from billing_provider_events where provider = 'revenuecat' and status = 'failed'",
    ) === "0",
    "no RevenueCat webhook failed",
  );

  console.info(`\nALL REVENUECAT CHECKS PASSED (${TASK})`);

  // A replay fixture of this run's webhooks (see apps/app/test/recorded): a whole lifecycle only.
  if (LIFECYCLE && process.env.RECORD_FIXTURE) {
    step("recording a replay fixture of the run");
    execFileSync("pnpm", ["exec", "tsx", "test/recorded/record.ts"], {
      cwd: fileURLToPath(new URL("../../apps/app", import.meta.url)),
      stdio: "inherit",
      env: {
        ...process.env,
        PROVIDER: "revenuecat",
        SCENARIO: WEB
          ? "RevenueCat Test Store renewals to expiry, Web Billing trials, refunds and a cancelled trial"
          : "RevenueCat Test Store renewals to expiry",
        EVENTS_FILE: process.env.RECORD_EVENTS,
        WEBHOOK_PATH: "/api/webhooks/billing/revenuecat",
        PARTNER_EMAILS: "remy@example.com,ivy@example.com",
        LIVE_DATABASE_URL: process.env.RECORD_DATABASE_URL,
        TEST_DATABASE_URL: process.env.RECORD_DATABASE_URL,
        OUT: process.env.RECORD_FIXTURE,
      },
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
  if (owner) {
    const text = await owner
      .locator("body")
      .innerText({ timeout: 5000 })
      .catch(() => "");
    console.error(`\n-- owner page: ${owner.url()}\n${text.slice(0, 1500)}`);
  }
  // What each Web Billing purchase page showed, Stripe's iframes included.
  for (const { label, page } of webPages) {
    const text = await page
      .locator("body")
      .innerText({ timeout: 5000 })
      .catch(() => "");
    console.error(`\n-- Web Billing ${label} page: ${page.url()}\n${text.slice(0, 1500)}`);
    for (const frame of page.frames().slice(1)) {
      const frameText = await frame
        .locator("body")
        .innerText({ timeout: 3000 })
        .catch(() => "");
      if (frameText.trim()) {
        console.error(
          `   [frame ${frame.url().slice(0, 60)}] ${frameText.replace(/\s+/g, " ").slice(0, 600)}`,
        );
      }
    }
  }
  try {
    console.error(
      `\n-- RevenueCat events\n${db(
        "select event_type || ' ' || status || ' ' || coalesce(outcome::text, '') || ' ' || coalesce(error, '') from billing_provider_events where provider = 'revenuecat' order by received_at",
      )}`,
    );
    console.error(
      `\n-- commissions\n${db(
        "select r.click_id, e.kind, e.state, e.amount from commission_entries e join referrals r on r.id = e.referral_id order by e.created_at",
      )}`,
    );
  } catch {}
} finally {
  await browser.close();
  if (webhookId) await rcV2("DELETE", `/integrations/webhooks/${webhookId}`).catch(() => {});
  for (const id of subscribers) {
    await rcV2("DELETE", `/customers/${encodeURIComponent(id)}`).catch(() => {});
  }
  console.info(`\ncleaned up RevenueCat objects of ${RUN}`);
}
