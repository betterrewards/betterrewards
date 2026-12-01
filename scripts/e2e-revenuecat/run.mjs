// End-to-end RevenueCat path against a real RevenueCat project and its Test Store. RevenueCat
// sends its real webhooks to the instance through a public tunnel (see ci.sh):
//
// - a link click and a code typed in the app ("Have a code?") are both written to the
//   subscriber as betterrewards_referral, as the SDK does
// - Test Store purchases send INITIAL_PURCHASE: each is attributed and earns a commission
// - Test Store renews monthly subscriptions every 5 minutes: RENEWAL earns again
// - after a few renewals Test Store expires the subscription: EXPIRATION ends the referral,
//   and its last RENEWAL, delivered after the EXPIRATION, does not reopen it
//
// Test Store has no refund or cancellation on demand (not in RevenueCat's API for this store),
// so refunds stay covered by apps/app/test/e2e/revenuecat.test.ts. See README.md.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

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

/** Commission rows of the referral created from this attribution id: "kind amount state". */
const ledgerFor = (attributionId) =>
  db(
    `select e.kind || ' ' || e.amount || ' ' || e.state from commission_entries e join referrals r on r.id = e.referral_id where r.click_id = '${attributionId}' order by e.created_at, e.id`,
  )
    .split("\n")
    .filter(Boolean);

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

  step("RevenueCat: a webhook integration to this instance");
  const webhook = await rcV2("POST", "/integrations/webhooks", {
    name: RUN,
    url: `${TUNNEL}/api/webhooks/revenuecat`,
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

  step("Test Store renews every 5 minutes: RENEWAL earns again");
  for (const { label, buyer } of buyers) {
    await waitFor(
      `a RENEWAL for the ${label}`,
      () => ledgerFor(buyer.attributionId).length >= 2,
      12 * 60_000,
    );
    check(true, `${label}: the renewal earns a second commission, without the device`);
  }

  step("Test Store lets the subscription lapse: EXPIRATION ends the referral");
  // Test Store renews a few times, then expires the subscription. It delivers the last RENEWAL
  // after the EXPIRATION, which must still earn but not reopen the subscription.
  const deadline = purchasedAt + 45 * 60_000;
  const referralOf = (attributionId) =>
    db(`select id from referrals where click_id = '${attributionId}'`);
  const eventCount = (referralId, where) =>
    Number(
      db(
        `select count(*) from billing_provider_events where provider = 'revenuecat' and status = 'processed' and outcome->>'referralId' = '${referralId}' and ${where}`,
      ),
    );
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
  check(
    db(
      "select count(*) from billing_provider_events where provider = 'revenuecat' and status = 'failed'",
    ) === "0",
    "no RevenueCat webhook failed",
  );

  console.info("\nALL REVENUECAT CHECKS PASSED");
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
