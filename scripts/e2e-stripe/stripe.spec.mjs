// End-to-end money path against a real Stripe test account: click → customer → payment →
// commission → approval → payout batch (CSV) → marked paid → partner emailed. Plus attribution
// by promotion code (subscription) and a refund after approval (commission unchanged, Q4), and
// the rest of the order lifecycle: renewals on a Stripe test clock under each commission
// duration, free trials (the $0 trial invoice earns nothing, the first paid invoice does, a
// trial cancelled in time is never charged), full and partial refunds before approval,
// cancellation, a dispute and a refund that fails. Hosted
// Checkout is not driven here: it shows an hCaptcha challenge to automated browsers, so
// checkout.session.completed attribution is covered by apps/app/test instead.
// Runs against the compose stack, with Stripe webhooks forwarded by the Stripe CLI. Every
// Stripe object it creates is named `br-e2e-…` and cleaned up at the end. See README.md.
// The setup wizards are covered once in scripts/e2e-onboarding; this run seeds their result.
import { execFileSync } from "node:child_process";
import { createRunner } from "../_lib/runner.mjs";
import { ledgerTextForCustomer, processedEventOutcome } from "../_lib/queries.mjs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { test } from "@playwright/test";

const APP = process.env.APP_URL ?? "http://localhost:3200";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8225";
const KEY = process.env.STRIPE_API_KEY ?? "";
const PG = process.env.POSTGRES_CONTAINER ?? "br-e2e-postgres-1";
const RUN = `br-e2e-${Date.now().toString(36)}`;
if (!/^(sk|rk)_test_/.test(KEY)) throw new Error("STRIPE_API_KEY must be a test-mode key");

const { db, check, sleep, waitFor } = createRunner({
  postgresContainer: PG,
  pollMs: 3000,
  timeoutMs: 180_000,
});

/** Stripe API call (form encoded). */
async function stripe(method, path, params = {}) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) body.append(key, String(value));
  const response = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: method === "GET" ? undefined : body,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`Stripe ${method} ${path}: ${json.error?.message}`);
  return json;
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

/** Ids of the Stripe objects this run created, for cleanup. */
const created = {
  /** @type {string[]} */ customers: [],
  /** @type {string[]} */ products: [],
  /** @type {string[]} */ subscriptions: [],
  /** @type {string[]} */ coupons: [],
  /** @type {string[]} */ promotionCodes: [],
  /** Deleting a test clock also deletes its customers and subscriptions. */
  /** @type {string[]} */ testClocks: [],
};

/** Records a click for a referral code, as the tracking snippet does, and returns its id. */
async function trackClick(code) {
  const response = await fetch(`${APP}/api/track/click`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
    body: JSON.stringify({ code, url: `https://www.saas.example.com/?via=${code}` }),
  });
  const { clickId } = await response.json();
  if (!String(clickId ?? "").startsWith("clk_")) throw new Error(`no click for ${code}`);
  return clickId;
}

/** Creates a program from the admin form. */
async function createProgram(page, { name, percent, paysOn, months, holdDays }) {
  await page.goto(`${APP}/admin/programs`);
  await page.click('button:has-text("New program")');
  await field(page, "Name").fill(name);
  await field(page, "Landing page URL").fill("https://www.saas.example.com/");
  await field(page, "Percent").fill(String(percent));
  await field(page, "Pays on").selectOption(paysOn);
  if (months) await field(page, "Months").fill(String(months));
  await page.click('summary:has-text("Advanced terms")');
  await field(page, "Hold period (days)").fill(String(holdDays));
  await page.locator('form button[type="submit"]').first().click();
  return waitFor(`program ${name}`, () => db(`select id from programs where name = '${name}'`));
}

/** Adds an approved partner to a program from the admin form; returns its id and link code. */
async function addPartner(page, name, email, programId) {
  await page.goto(`${APP}/admin/partners`);
  await page.click('button:has-text("Add partner")');
  await page.fill("#p-name", name);
  await page.fill("#p-email", email);
  await page.selectOption("#p-program", programId);
  await page.locator('form button[type="submit"]').first().click();
  const id = await waitFor(`partner ${name}`, () =>
    db(
      `select id from partners where email = '${email}' and program_id = '${programId}' and status = 'approved'`,
    ),
  );
  return { id, code: db(`select code from referral_codes where partner_id = '${id}' limit 1`) };
}

const processed = (type, objectId) =>
  waitFor(`${type} for ${objectId}`, () => processedEventOutcome(db, "stripe", type, objectId));
const ledgerOf = (customerId) => ledgerTextForCustomer(db, customerId);

const started = new Date();
/** When the order lifecycle starts: the replay fixture records its deliveries from here. */
let lifecycleStartedAt = "";
/** @type {Record<string, import("playwright-core").Page>} */
const pages = {};

test.describe.serial("stripe end-to-end money path", () => {
  let browser;
  let owner;
  let partner;
  let failed = false;
  let product;
  let oneTime;
  let monthly;
  let program;
  let programId;
  let partnerId;
  let promoCode;
  let promoId;
  let referralCode;
  let click;
  let customer;
  let invoice;
  let first;
  let subscription;
  let second;
  let niaId;
  let charges;
  let batchId;
  let lateCustomer;
  let hal;
  let fay;
  let max;
  let clockStart;
  let clock;
  let trialClock;
  let subscribe;
  let buyer;
  let halSub;
  let faySub;
  let maxSub;
  let upSub;
  let fayTrial;
  let halTrial;
  let outcome;
  let advanceClock;
  let renewals;
  let dispute;
  test.beforeAll(async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
    owner = await (await browser.newContext({ locale: "en-US" })).newPage();
    partner = await (await browser.newContext({ locale: "en-US" })).newPage();
    Object.assign(pages, { owner, partner });
  });
  test.afterEach(async ({ request: _request }, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) failed = true;
  });
  test("owner: seeded brand, Stripe catalog imported", async () => {
    product = await stripe("POST", "/products", { name: `${RUN} plan` });
    created.products.push(product.id);
    oneTime = await stripe("POST", "/prices", {
      product: product.id,
      currency: "usd",
      unit_amount: 10_000,
    });
    monthly = await stripe("POST", "/prices", {
      product: product.id,
      currency: "usd",
      unit_amount: 5_000,
      "recurring[interval]": "month",
    });
    // The onboarding UI is covered by scripts/e2e-onboarding. Seed its result so this run only
    // exercises the money path.
    db(
      `update settings set business_name = 'Acme', website_url = 'https://www.saas.example.com/', payout_minimums = '{"usd":1000}'::jsonb, onboarding_completed_at = now()`,
    );
    await signIn(owner, "owner@acme.example.com");
    await owner.waitForURL(/\/admin\/?$/);
    check(
      db("select onboarding_completed_at is not null from settings") === "t",
      "owner starts in the dashboard",
    );
    await owner.goto(`${APP}/admin/stripe`);
    await owner.getByRole("button", { name: "Import products" }).click();
    await waitFor("catalog import", () =>
      db(`select id from web_products where id = '${product.id}'`),
    );
    check(true, "Stripe product imported into the catalog");
  });
  test("owner: program with a 10% customer discount, partner added", async () => {
    await owner.goto(`${APP}/admin/programs`);
    await owner.click('button:has-text("New program")');
    await field(owner, "Name").fill(`${RUN} Pro`);
    await field(owner, "Landing page URL").fill("https://www.saas.example.com/");
    await field(owner, "Percent").fill("25");
    await field(owner, "Pays on").selectOption("lifetime");
    await owner.click('summary:has-text("Advanced terms")');
    await field(owner, "Hold period (days)").fill("0");
    await owner.locator('label:has-text("Customer discount") input[type="checkbox"]').check();
    await field(owner, "Discount %").fill("10");
    // Products are grouped by billing period, one select per store: add the Stripe product from
    // the first period it shows under (a Stripe product covers all of its periods).
    const planOption = owner.locator("option", { hasText: `${RUN} plan` });
    await owner
      .locator("select", { has: planOption })
      .first()
      .selectOption((await planOption.first().getAttribute("value")) ?? "");
    await owner.locator('form button[type="submit"]').first().click();
    await waitFor("program saved", () =>
      db(`select coupon_id from programs where name = '${RUN} Pro'`),
    );
    program = db(
      `select id || '|' || coalesce(coupon_id, '') from programs where name = '${RUN} Pro'`,
    ).split("|");
    programId = program[0];
    check(Boolean(program[1]), "Stripe coupon created for the program discount");
    created.coupons.push(program[1]);
    const coupon = await stripe("GET", `/coupons/${program[1]}?expand[]=applies_to`);
    check(
      coupon.applies_to?.products?.length === 1 && coupon.applies_to.products[0] === product.id,
      "the coupon only applies to the program's product",
    );

    await owner.goto(`${APP}/admin/partners`);
    await owner.click('button:has-text("Add partner")');
    await owner.fill("#p-name", "Erin Example");
    await owner.fill("#p-email", "erin@example.com");
    await owner.selectOption("#p-program", programId);
    await owner.locator('form button[type="submit"]').first().click();
    await owner.waitForSelector("text=Erin Example");
    partnerId = await waitFor("approved partner", () =>
      db(
        `select id from partners where email = 'erin@example.com' and program_id = '${programId}' and status = 'approved'`,
      ),
    );
    referralCode = db(`select code from referral_codes where partner_id = '${partnerId}' limit 1`);
    const promo = await waitFor("promotion code", () =>
      db(
        `select code || '|' || external_id from promotion_codes where partner_id = '${partnerId}'`,
      ),
    );
    [promoCode, promoId] = promo.split("|");
    created.promotionCodes.push(promoId);
    check(
      Boolean(referralCode) && Boolean(promoId),
      `referral code and Stripe promotion code ${promoCode}`,
    );
    await mailTo("erin@example.com", started, /Welcome to/);
    check(true, "partner welcomed by email");
  });
  test("partner: portal account (onboarding is covered by scripts/e2e-onboarding)", async () => {
    // Pre-create the user so sign-in lands in the portal instead of the setup wizard.
    db(
      `insert into users (id, email, name, role, onboarding_completed_at) values ('usr_e2e_erin', 'erin@example.com', 'Erin Example', 'partner', now()) on conflict (email) do update set name = excluded.name, role = 'partner', onboarding_completed_at = now()`,
    );
    // The auth hook links new users only; link this existing user to the partner row explicitly.
    db(
      `update partners set user_id = (select id from users where email = 'erin@example.com') where lower(email) = 'erin@example.com'`,
    );
    await signIn(partner, "erin@example.com");
    await partner.waitForURL(/\/(portal|portal\/onboarding)/);
    if (partner.url().includes("/portal/onboarding")) {
      // Magic-link sign-in may have created its own user row; mark it complete without walking
      // the wizard, which scripts/e2e-onboarding owns.
      db(`update users set onboarding_completed_at = now() where email = 'erin@example.com'`);
      await partner.goto(`${APP}/portal`);
    }
    await partner.waitForURL(/\/portal\/?$/);
    check(true, "existing partner lands in the portal");
    await partner.goto(`${APP}/portal/account?tab=payout`);
    await partner.waitForSelector("#payee-method");
    await partner.selectOption("#payee-method", "wise");
    await partner.fill("#payee-details", "erin@wise.example.com");
    await partner.click('form:has(#payee-method) button[type="submit"]');
    await waitFor("payee saved", () => db("select count(*) from payee_details") !== "0", 15_000);
    check(true, "payout method saved from the portal");
  });
  test("visitor clicks the link; the SDK writes the click id onto the Stripe customer", async () => {
    click = await (
      await fetch(`${APP}/api/track/click`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
        body: JSON.stringify({
          code: referralCode,
          url: `https://www.saas.example.com/?via=${referralCode}`,
        }),
      })
    ).json();
    check(String(click.clickId ?? "").startsWith("clk_"), "click recorded");

    customer = await stripe("POST", "/customers", {
      name: `${RUN} click customer`,
      email: `${RUN}-click@example.com`,
      "metadata[betterrewards_referral]": click.clickId,
      payment_method: "pm_card_visa",
      "invoice_settings[default_payment_method]": "pm_card_visa",
    });
    created.customers.push(customer.id);
  });
  test("payment by invoice is attributed to the click", async () => {
    // `price` on older API versions, `pricing[price]` on newer ones.
    await stripe("POST", "/invoiceitems", { customer: customer.id, price: oneTime.id }).catch(() =>
      stripe("POST", "/invoiceitems", { customer: customer.id, "pricing[price]": oneTime.id }),
    );
    invoice = await stripe("POST", "/invoices", {
      customer: customer.id,
      collection_method: "charge_automatically",
      pending_invoice_items_behavior: "include",
      auto_advance: "false",
    });
    invoice = await stripe("POST", `/invoices/${invoice.id}/finalize`);
    invoice = await stripe("POST", `/invoices/${invoice.id}/pay`);
    check(invoice.status === "paid", "Stripe invoice paid ($100.00)");
    first = await waitFor("commission from the invoice", () =>
      db(
        `select amount || '|' || state from commission_entries where partner_id = '${partnerId}' and kind = 'earning' order by created_at limit 1`,
      ),
    );
    check(first.startsWith("2500|"), `commission 25% = $25.00 (${first})`);
    check(
      db(
        `select source from referrals where partner_id = '${partnerId}' and customer_key = '${customer.id}'`,
      ) === "click",
      "referral source: click",
    );

    await owner.goto(`${APP}/admin/conversions`);
    await owner.waitForSelector(`text=${RUN} plan`);
    check(
      await owner.locator("tr", { hasText: "Erin Example" }).first().isVisible(),
      "conversions list shows the sale and what was sold",
    );
  });
  test("subscription with the partner's promotion code is attributed to the code", async () => {
    const promoCustomer = await stripe("POST", "/customers", {
      name: `${RUN} promo customer`,
      email: `${RUN}-promo@example.com`,
      payment_method: "pm_card_visa",
      "invoice_settings[default_payment_method]": "pm_card_visa",
    });
    created.customers.push(promoCustomer.id);
    subscription = await stripe("POST", "/subscriptions", {
      customer: promoCustomer.id,
      "items[0][price]": monthly.id,
      "discounts[0][promotion_code]": promoId,
    }).catch(() =>
      stripe("POST", "/subscriptions", {
        customer: promoCustomer.id,
        "items[0][price]": monthly.id,
        promotion_code: promoId,
      }),
    );
    created.subscriptions.push(subscription.id);
    second = await waitFor("commission from the subscription", () =>
      db(
        `select e.amount from commission_entries e join referrals r on r.id = e.referral_id where r.customer_key = '${promoCustomer.id}' and e.kind = 'earning'`,
      ),
    );
    check(
      second === "1125",
      `commission 25% of $45.00 after the 10% discount = $11.25 (${second})`,
    );
    check(
      db(`select source from referrals where customer_key = '${promoCustomer.id}'`) ===
        "promotion_code",
      "referral source: promotion code",
    );

    await mailTo("erin@example.com", started, /You earned \$25\.00 /);
    check(true, "partner emailed about the first sale");
  });
  test("a partner buying through their own link earns nothing", async () => {
    const ownClick = await (
      await fetch(`${APP}/api/track/click`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
        body: JSON.stringify({
          code: referralCode,
          url: `https://www.saas.example.com/?via=${referralCode}`,
        }),
      })
    ).json();
    const selfCustomer = await stripe("POST", "/customers", {
      name: `${RUN} self purchase`,
      email: "erin+own-store@example.com",
      "metadata[betterrewards_referral]": ownClick.clickId,
      payment_method: "pm_card_visa",
      "invoice_settings[default_payment_method]": "pm_card_visa",
    });
    created.customers.push(selfCustomer.id);
    const selfSubscription = await stripe("POST", "/subscriptions", {
      customer: selfCustomer.id,
      "items[0][price]": monthly.id,
    });
    created.subscriptions.push(selfSubscription.id);
    await waitFor(
      "self-referral blocked",
      () => db("select count(*) from audit_events where type = 'referral.self_blocked'") !== "0",
    );
    check(
      db(`select count(*) from referrals where customer_key = '${selfCustomer.id}'`) === "0",
      "no referral and no commission for a self-purchase",
    );
  });
  test("a partner with no payout method is held out of the batch and told", async () => {
    await owner.goto(`${APP}/admin/partners`);
    await owner.click('button:has-text("Add partner")');
    await owner.fill("#p-name", "Nia NoMethod");
    await owner.fill("#p-email", "nia@example.com");
    await owner.selectOption("#p-program", programId);
    await owner.locator('form button[type="submit"]').first().click();
    niaId = await waitFor("second partner", () =>
      db("select id from partners where email = 'nia@example.com' and status = 'approved'"),
    );
    const niaCode = db(`select code from referral_codes where partner_id = '${niaId}' limit 1`);
    const niaClick = await (
      await fetch(`${APP}/api/track/click`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
        body: JSON.stringify({
          code: niaCode,
          url: `https://www.saas.example.com/?via=${niaCode}`,
        }),
      })
    ).json();
    const niaCustomer = await stripe("POST", "/customers", {
      name: `${RUN} nia customer`,
      email: `${RUN}-nia@example.com`,
      "metadata[betterrewards_referral]": niaClick.clickId,
      payment_method: "pm_card_visa",
      "invoice_settings[default_payment_method]": "pm_card_visa",
    });
    created.customers.push(niaCustomer.id);
    const niaSubscription = await stripe("POST", "/subscriptions", {
      customer: niaCustomer.id,
      "items[0][price]": monthly.id,
    });
    created.subscriptions.push(niaSubscription.id);
    await waitFor("Nia's commission", () =>
      db(`select count(*) from commission_entries where partner_id = '${niaId}'`) !== "0"
        ? "yes"
        : "",
    );
  });
  test("hold period elapses; commissions are approved", async () => {
    await waitFor(
      "both commissions approved",
      () =>
        db(
          `select count(*) from commission_entries where partner_id = '${partnerId}' and state = 'approved'`,
        ) === "2" &&
        db(
          `select count(*) from commission_entries where partner_id = '${niaId}' and state = 'approved'`,
        ) === "1",
    );
    check(true, "approved by the scheduled job");
    await mailTo("erin@example.com", started, /Commissions approved/);
    check(true, "partner emailed that commissions are payable");
  });
  test("refund after approval does not change the commission (decision Q4)", async () => {
    charges = await stripe("GET", `/charges?customer=${customer.id}`);
    await stripe("POST", "/refunds", { charge: charges.data[0].id });
    await sleep(8000);
    check(
      db(
        `select count(*) from commission_entries where partner_id = '${partnerId}' and state = 'approved'`,
      ) === "2" &&
        db(
          `select count(*) from commission_entries where partner_id = '${partnerId}' and kind = 'reversal'`,
        ) === "0",
      "approved commission kept, no reversal",
    );
  });
  test("payout batch, CSV with the payout method, marked paid, partner emailed", async () => {
    await owner.goto(`${APP}/admin/payouts`);
    await owner.waitForSelector("tr:has-text('Nia NoMethod') >> text=No payout method");
    check(true, "the batch preview flags the partner with no payout method");
    await owner.click('button:has-text("Create payout batch")');
    batchId = await waitFor("payout batch", () =>
      db("select id from payout_batches order by created_at desc limit 1"),
    );
    await owner.reload();
    const csv = await (
      await owner.request.get(`${APP}/api/admin/payout-batches/${batchId}/csv`)
    ).text();
    const row = csv.split("\r\n").find((line) => line.includes("erin@example.com")) ?? "";
    check(
      row.includes(",USD,36.25,3625,") &&
        row.includes("wise") &&
        row.includes("erin@wise.example.com"),
      "CSV row: $36.25 to Erin via Wise",
    );
    await owner.click('button:has-text("Mark paid")');
    await owner
      .locator('[role="dialog"] input, [role="dialog"] textarea')
      .first()
      .fill(`${RUN}-transfer`);
    await owner.click('[role="dialog"] button[type="submit"]');
    await waitFor(
      "payout paid",
      () => db(`select status from payouts where batch_id = '${batchId}'`) === "paid",
      30_000,
    );
    check(
      db(
        `select count(*) from commission_entries where partner_id = '${partnerId}' and state = 'paid'`,
      ) === "2",
      "both commissions paid",
    );
    check(
      db(`select count(*) from payouts where partner_id = '${niaId}'`) === "0",
      "the partner with no payout method is not in the batch",
    );
    await mailTo("nia@example.com", started, /Add a payout method/);
    check(true, "and is asked to add one");
    const paidMail = await mailTo("erin@example.com", started, /Payout sent: \$36\.25/);
    check(paidMail.Text.includes(`${RUN}-transfer`), "partner emailed with the reference");
  });
  test("partner portal shows the payout", async () => {
    await partner.goto(`${APP}/portal/payouts`);
    await partner.waitForSelector("text=$36.25");
    check(true, "portal payouts page shows $36.25 paid");
    await partner.waitForSelector(`td:has-text("${RUN}-transfer")`);
    check(true, "portal shows the payment reference");
    const payoutId = db(`select id from payouts where batch_id = '${batchId}' limit 1`);
    const statement = await partner.request.get(`${APP}/api/payouts/${payoutId}/statement`);
    const statementText = await statement.text();
    check(
      statement.ok() &&
        statementText.includes("Payout statement") &&
        statementText.includes("36.25"),
      "partner can open a payout statement",
    );
  });
  test("analytics show the money", async () => {
    await owner.goto(`${APP}/admin/analytics`);
    await owner.waitForSelector("text=By partner");
    check(
      await owner.locator("tr", { hasText: "Erin Example" }).locator("text=$36.25").isVisible(),
      "admin analytics: $36.25 commission for Erin",
    );
    await partner.goto(`${APP}/portal/analytics`);
    await partner.waitForSelector("text=By program");
    check(
      await partner
        .locator("tr", { hasText: `${RUN} Pro` })
        .locator("text=$36.25")
        .isVisible(),
      "portal analytics: $36.25 for the program",
    );
  });
  test("dashboards show the real money", async () => {
    await partner.goto(`${APP}/portal`);
    const recent = partner.locator("section", {
      has: partner.locator('h2:has-text("Recent commissions")'),
    });
    await recent.locator("text=$25.00").first().waitFor();
    check(
      await recent.locator("text=$11.25").first().isVisible(),
      "partner overview lists both commissions",
    );
    await owner.goto(`${APP}/admin`);
    const topPartners = owner.locator("section", {
      has: owner.locator('h2:has-text("Top partners")'),
    });
    await topPartners.locator("tr", { hasText: "Erin Example" }).waitFor();
    check(
      await topPartners
        .locator("tr", { hasText: "Erin Example" })
        .locator("text=$36.25")
        .isVisible(),
      "owner overview ranks the partner with the real commission",
    );
  });
  test("the discount applies only to the program's product", async () => {
    lateCustomer = await stripe("POST", "/customers", {
      name: `${RUN} late customer`,
      email: `${RUN}-late@example.com`,
      payment_method: "pm_card_visa",
      "invoice_settings[default_payment_method]": "pm_card_visa",
    });
    created.customers.push(lateCustomer.id);
    const otherProduct = await stripe("POST", "/products", { name: `${RUN} other` });
    created.products.push(otherProduct.id);
    const otherPrice = await stripe("POST", "/prices", {
      product: otherProduct.id,
      currency: "usd",
      unit_amount: 5_000,
      "recurring[interval]": "month",
    });
    const previewFor = (price) =>
      stripe("POST", "/invoices/create_preview", {
        customer: lateCustomer.id,
        "subscription_details[items][0][price]": price,
        "discounts[0][promotion_code]": promoId,
      });
    check((await previewFor(monthly.id)).total === 4_500, "program product: 10% off");
    const otherPreview = await previewFor(otherPrice.id).catch(() => null);
    check(
      otherPreview === null || otherPreview.total === 5_000,
      "another product gets no discount",
    );
  });
  test("archiving the program turns its Stripe code off", async () => {
    const archivedAt = new Date();
    await owner.goto(`${APP}/admin/programs`);
    await owner
      .locator("section", { hasText: `${RUN} Pro` })
      .locator('button:has-text("Archive")')
      .click();
    await waitFor(
      "program archived",
      () => db(`select status from programs where id = '${programId}'`) === "archived",
      15_000,
    );
    await waitFor(
      "Stripe code off",
      async () => (await stripe("GET", `/promotion_codes/${promoId}`)).active === false,
      20_000,
    );
    check(true, "promotion code inactive in Stripe");
    const closedClick = await fetch(`${APP}/api/track/click`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code: referralCode }),
    });
    check(closedClick.status === 404, "the archived program's link records no click");
    await mailTo("erin@example.com", archivedAt, /has ended/);
    check(true, "the partner is emailed that the program ended");
    const refused = await stripe("POST", "/subscriptions", {
      customer: lateCustomer.id,
      "items[0][price]": monthly.id,
      "discounts[0][promotion_code]": promoId,
    }).then(
      (late) => {
        created.subscriptions.push(late.id);
        return false;
      },
      () => true,
    );
    check(refused, "Stripe refuses the code at checkout");

    // ------------------------------------------------------------------- the order lifecycle
    // A 30-day hold keeps these commissions pending, so refunds and disputes reverse them
    // (after approval they are frozen, decision Q4, covered above).
    lifecycleStartedAt = new Date().toISOString();
  });
  test("programs for each commission duration, with a 30-day hold", async () => {
    const lifetimeProgram = await createProgram(owner, {
      name: `${RUN} Lifetime`,
      percent: 20,
      paysOn: "lifetime",
      holdDays: 30,
    });
    const firstProgram = await createProgram(owner, {
      name: `${RUN} First`,
      percent: 20,
      paysOn: "first_payment",
      holdDays: 30,
    });
    const monthsProgram = await createProgram(owner, {
      name: `${RUN} Months`,
      percent: 20,
      paysOn: "fixed_months",
      months: 2,
      holdDays: 30,
    });
    hal = await addPartner(owner, "Hal Lifetime", "hal@example.com", lifetimeProgram);
    fay = await addPartner(owner, "Fay First", "fay@example.com", firstProgram);
    max = await addPartner(owner, "Max Months", "max@example.com", monthsProgram);
    check(true, "lifetime, first-payment-only and 2-month programs, one partner each");
  });
  test("subscriptions on a Stripe test clock earn their first commission", async () => {
    clockStart = Math.floor(Date.now() / 1000);
    clock = await stripe("POST", "/test_helpers/test_clocks", {
      frozen_time: clockStart,
      name: RUN,
    });
    created.testClocks.push(clock.id);
    // A test clock holds at most three customers: the trials run on a second clock, moved with
    // the first.
    trialClock = await stripe("POST", "/test_helpers/test_clocks", {
      frozen_time: clockStart,
      name: `${RUN} trials`,
    });
    created.testClocks.push(trialClock.id);
    subscribe = async (label, member, { onClock = clock, trialDays = 0 } = {}) => {
      const clickId = await trackClick(member.code);
      buyer = await stripe("POST", "/customers", {
        name: `${RUN} ${label}`,
        email: `${RUN}-${label}@example.com`,
        test_clock: onClock.id,
        "metadata[betterrewards_referral]": clickId,
        payment_method: "pm_card_visa",
        "invoice_settings[default_payment_method]": "pm_card_visa",
      });
      const sub = await stripe("POST", "/subscriptions", {
        customer: buyer.id,
        "items[0][price]": monthly.id,
        ...(trialDays ? { trial_period_days: trialDays } : {}),
      });
      return { customer: buyer.id, subscription: sub.id, firstInvoice: sub.latest_invoice };
    };
    halSub = await subscribe("lifetime", hal);
    faySub = await subscribe("first", fay);
    maxSub = await subscribe("months", max);
    // Upgraded mid-period below. A test clock takes 3 customers: this one shares the trial clock,
    // which advances with the main one.
    upSub = await subscribe("upgrade", hal, { onClock: trialClock });
    for (const sub of [halSub, faySub, maxSub, upSub]) {
      await waitFor(
        `first commission for ${sub.customer}`,
        () => ledgerOf(sub.customer).length === 1,
      );
      check(
        ledgerOf(sub.customer)[0] === "earning 1000 pending",
        `first payment: 20% of $50.00 = $10.00, pending (${sub.customer})`,
      );
    }
  });
  test("free trials: the $0 trial invoice earns nothing and records no referral", async () => {
    // Fay's program pays on the first payment only: the trial must not use up that payment.
    fayTrial = await subscribe("first-trial", fay, { onClock: trialClock, trialDays: 7 });
    // Hal's buyer cancels during the trial, so the trial ends without a payment.
    halTrial = await subscribe("lifetime-trial", hal, { onClock: trialClock, trialDays: 7 });
    await stripe("POST", `/subscriptions/${halTrial.subscription}`, {
      cancel_at_period_end: "true",
    });
    for (const trial of [fayTrial, halTrial]) {
      outcome = await processed("invoice.paid", trial.firstInvoice);
      check(
        outcome.includes("nothing_paid") && ledgerOf(trial.customer).length === 0,
        `the trial's $0 invoice is skipped as nothing paid (${trial.customer})`,
      );
      check(
        db(`select count(*) from referrals where customer_key = '${trial.customer}'`) === "0",
        `no referral before the first payment (${trial.customer})`,
      );
    }

    /** Moves both clocks and waits until Stripe has billed and settled what fell due. */
    advanceClock = async (days) => {
      for (const id of [clock.id, trialClock.id]) {
        await stripe("POST", `/test_helpers/test_clocks/${id}/advance`, {
          frozen_time: clockStart + days * 86_400,
        });
      }
      for (const id of [clock.id, trialClock.id]) {
        await waitFor(
          `test clock ${id} at +${days} days`,
          async () => (await stripe("GET", `/test_helpers/test_clocks/${id}`)).status === "ready",
          300_000,
        );
      }
    };
    /** The subscription's paid renewal invoices, oldest first. */
    renewals = async (subscriptionId) =>
      (await stripe("GET", `/invoices?subscription=${subscriptionId}&limit=20`)).data
        .filter((inv) => inv.billing_reason === "subscription_cycle" && inv.status === "paid")
        .toSorted((a, b) => a.created - b.created);
  });
  test("first renewal: lifetime and 2-month programs earn, first-payment-only does not", async () => {
    await advanceClock(32);
    const halRenewal = await waitFor(
      "Hal's renewal",
      async () => (await renewals(halSub.subscription))[0],
    );
    const fayRenewal = await waitFor(
      "Fay's renewal",
      async () => (await renewals(faySub.subscription))[0],
    );
    const maxRenewal = await waitFor(
      "Max's renewal",
      async () => (await renewals(maxSub.subscription))[0],
    );
    await processed("invoice.paid", halRenewal.id);
    check(
      ledgerOf(halSub.customer).join(",") === "earning 1000 pending,earning 1000 pending",
      "lifetime: the renewal earns again, attributed without a cookie",
    );
    const fayOutcome = await processed("invoice.paid", fayRenewal.id);
    check(
      ledgerOf(faySub.customer).length === 1 && fayOutcome.includes("first_payment_only"),
      "first payment only: the renewal earns nothing",
    );
    await processed("invoice.paid", maxRenewal.id);
    check(ledgerOf(maxSub.customer).length === 2, "2 months: a renewal inside the window earns");
    await waitFor(
      "subscription status from customer.subscription.updated",
      () =>
        db(
          `select subscription_status from referrals where customer_key = '${halSub.customer}'`,
        ) === "active",
    );
    check(true, "customer.subscription.updated keeps the referral's subscription status");
  });
  test("an upgrade mid-period earns on what its proration invoice charges", async () => {
    const upRenewal = await waitFor(
      "the renewal before the upgrade",
      async () => (await renewals(upSub.subscription))[0],
    );
    await processed("invoice.paid", upRenewal.id);
    const premium = await stripe("POST", "/prices", {
      product: monthly.product,
      currency: "usd",
      unit_amount: 10_000,
      "recurring[interval]": "month",
    });
    const upItem = (await stripe("GET", `/subscriptions/${upSub.subscription}`)).items.data[0];
    const upgraded = await stripe("POST", `/subscriptions/${upSub.subscription}`, {
      "items[0][id]": upItem.id,
      "items[0][price]": premium.id,
      proration_behavior: "always_invoice",
    });
    const proration = await stripe("GET", `/invoices/${upgraded.latest_invoice}`);
    const prorationLines = proration.lines.data.map((line) => line.amount);
    await processed("invoice.paid", proration.id);
    const upLedger = ledgerOf(upSub.customer);
    check(
      prorationLines.some((amount) => amount < 0) &&
        proration.amount_paid > 0 &&
        upLedger.length === 3 &&
        upLedger[2] === `earning ${Math.floor(proration.amount_paid * 0.2)} pending`,
      `the proration invoice (lines ${prorationLines.join(" ")}, paid ${proration.amount_paid}) earns 20% of what it charged (${upLedger[2]})`,
    );
  });
  test("the trial converts: its first paid invoice earns, a trial cancelled in time does not", async () => {
    const fayTrialPaid = await waitFor(
      "the first paid invoice after Fay's buyer's trial",
      async () => (await renewals(fayTrial.subscription))[0],
    );
    await processed("invoice.paid", fayTrialPaid.id);
    check(
      fayTrialPaid.amount_paid === 5_000 &&
        ledgerOf(fayTrial.customer).join(",") === "earning 1000 pending",
      "first payment only: the payment after the trial is the first payment and earns $10.00",
    );
    check(
      db(
        `select r.click_id is not null from referrals r where r.customer_key = '${fayTrial.customer}'`,
      ) === "t",
      "the converted trial is attributed to the click from before the trial",
    );
    await waitFor(
      "the cancelled trial ended",
      async () =>
        (await stripe("GET", `/subscriptions/${halTrial.subscription}`)).status === "canceled",
    );
    await processed("customer.subscription.deleted", halTrial.subscription);
    check(
      (await renewals(halTrial.subscription)).length === 0 &&
        ledgerOf(halTrial.customer).length === 0 &&
        db(`select count(*) from referrals where customer_key = '${halTrial.customer}'`) === "0",
      "a trial cancelled before it ends is never charged and earns nothing",
    );
  });
  test("refunds before approval reverse the commission", async () => {
    const halCharges = (await stripe("GET", `/charges?customer=${halSub.customer}&limit=10`)).data
      .filter((charge) => charge.paid)
      .toSorted((a, b) => a.created - b.created);
    check(halCharges.length === 2, "Stripe has the first payment and the renewal");
    await stripe("POST", "/refunds", { charge: halCharges[1].id });
    await processed("charge.refunded", halCharges[1].id);
    check(
      ledgerOf(halSub.customer).join(",") ===
        "earning 1000 pending,earning 1000 pending,reversal -1000 pending",
      "full refund of the renewal reverses its pending commission in full",
    );
    await stripe("POST", "/refunds", { charge: halCharges[0].id, amount: 2500 });
    await processed("charge.refunded", halCharges[0].id);
    check(
      ledgerOf(halSub.customer).join(",") ===
        "earning 1000 pending,earning 1000 pending,reversal -1000 pending,reversal -500 pending",
      "half refund of the first payment adds a pending -$5.00 reversal",
    );
  });
  test("cancelling a subscription ends the referral and stops renewals", async () => {
    await stripe("DELETE", `/subscriptions/${halSub.subscription}`);
    await waitFor(
      "subscription ended",
      () =>
        db(
          `select subscription_status || '|' || (subscription_ended_at is not null) from referrals where customer_key = '${halSub.customer}'`,
        ) === "canceled|true",
    );
    check(true, "customer.subscription.deleted records the cancellation on the referral");
  });
  test("second renewal: the 2-month window has elapsed", async () => {
    // The window is anchored on the first commission and measured to the payment's Stripe event
    // time, which a test clock moves: the renewal two months on is just past the window.
    await advanceClock(63);
    const maxSecond = await waitFor(
      "Max's second renewal",
      async () => (await renewals(maxSub.subscription))[1],
    );
    const maxOutcome = await processed("invoice.paid", maxSecond.id);
    console.info(
      `  first commission ${db(`select min(e.created_at) from commission_entries e join referrals r on r.id = e.referral_id where r.customer_key = '${maxSub.customer}'`)}, second renewal event ${db(`select provider_created_at from billing_events where provider = 'stripe' and event_type = 'invoice.paid' and object_id = '${maxSecond.id}'`)}`,
    );
    check(
      ledgerOf(maxSub.customer).length === 2 && maxOutcome.includes("fixed_duration_elapsed"),
      "2 months: a renewal after the window earns nothing",
    );
    const faySecond = await waitFor(
      "Fay's second renewal",
      async () => (await renewals(faySub.subscription))[1],
    );
    await processed("invoice.paid", faySecond.id);
    check(ledgerOf(faySub.customer).length === 1, "first payment only: still one commission");
    const fayTrialSecond = await waitFor(
      "the renewal after the trial's first payment",
      async () => (await renewals(fayTrial.subscription))[1],
    );
    const fayTrialOutcome = await processed("invoice.paid", fayTrialSecond.id);
    check(
      ledgerOf(fayTrial.customer).length === 1 && fayTrialOutcome.includes("first_payment_only"),
      "first payment only, after a trial: the next renewal earns nothing",
    );
    check(
      (await renewals(halSub.subscription)).length === 1 && ledgerOf(halSub.customer).length === 4,
      "the cancelled subscription bills nothing more",
    );
    const upSecond = await waitFor(
      "the renewal after the upgrade",
      async () => (await renewals(upSub.subscription))[1],
    );
    await processed("invoice.paid", upSecond.id);
    check(
      ledgerOf(upSub.customer).at(-1) === "earning 2000 pending",
      "after the upgrade, a renewal earns 20% of the new $100.00 price",
    );
  });
  test("a dispute before approval reverses the commission, and winning it brings it back", async () => {
    const disputeClick = await trackClick(hal.code);
    const disputeCustomer = await stripe("POST", "/customers", {
      name: `${RUN} dispute customer`,
      email: `${RUN}-dispute@example.com`,
      "metadata[betterrewards_referral]": disputeClick,
      payment_method: "pm_card_createDispute",
      "invoice_settings[default_payment_method]": "pm_card_createDispute",
    });
    created.customers.push(disputeCustomer.id);
    await stripe("POST", "/invoiceitems", {
      customer: disputeCustomer.id,
      price: oneTime.id,
    }).catch(() =>
      stripe("POST", "/invoiceitems", {
        customer: disputeCustomer.id,
        "pricing[price]": oneTime.id,
      }),
    );
    let disputed = await stripe("POST", "/invoices", {
      customer: disputeCustomer.id,
      collection_method: "charge_automatically",
      pending_invoice_items_behavior: "include",
      auto_advance: "false",
    });
    disputed = await stripe("POST", `/invoices/${disputed.id}/finalize`);
    disputed = await stripe("POST", `/invoices/${disputed.id}/pay`);
    await processed("invoice.paid", disputed.id);
    // The test card opens its dispute within seconds, so its reversal may already follow.
    check(
      ledgerOf(disputeCustomer.id)[0] === "earning 2000 pending",
      "the $100.00 payment earns $20.00, pending",
    );
    dispute = await waitFor("dispute opened", async () => {
      const list = await stripe("GET", `/disputes?limit=10`);
      const disputedCharges = await stripe("GET", `/charges?customer=${disputeCustomer.id}`);
      const chargeId = disputedCharges.data[0]?.id;
      return list.data.find((item) => item.charge === chargeId);
    });
    await processed("charge.dispute.created", dispute.id);
    check(
      ledgerOf(disputeCustomer.id).join(",") === "earning 2000 pending,reversal -2000 pending",
      "charge.dispute.created reverses the pending commission",
    );
    // Test mode decides a dispute from its evidence: "winning_evidence" wins it.
    await stripe("POST", `/disputes/${dispute.id}`, {
      "evidence[uncategorized_text]": "winning_evidence",
      submit: "true",
    });
    await processed("charge.dispute.closed", dispute.id);
    check(
      ledgerOf(disputeCustomer.id).join(",") ===
        "earning 2000 pending,reversal -2000 void dispute_won",
      "charge.dispute.closed (won) voids the reversal: the commission is back",
    );
  });
  test("a refund that fails gives the commission back", async () => {
    const refundFailClick = await trackClick(hal.code);
    const refundFailCustomer = await stripe("POST", "/customers", {
      name: `${RUN} refund-fail customer`,
      email: `${RUN}-refund-fail@example.com`,
      "metadata[betterrewards_referral]": refundFailClick,
      payment_method: "pm_card_refundFail",
      "invoice_settings[default_payment_method]": "pm_card_refundFail",
    });
    created.customers.push(refundFailCustomer.id);
    await stripe("POST", "/invoiceitems", {
      customer: refundFailCustomer.id,
      price: oneTime.id,
    }).catch(() =>
      stripe("POST", "/invoiceitems", {
        customer: refundFailCustomer.id,
        "pricing[price]": oneTime.id,
      }),
    );
    let refundFailInvoice = await stripe("POST", "/invoices", {
      customer: refundFailCustomer.id,
      collection_method: "charge_automatically",
      pending_invoice_items_behavior: "include",
      auto_advance: "false",
    });
    refundFailInvoice = await stripe("POST", `/invoices/${refundFailInvoice.id}/finalize`);
    refundFailInvoice = await stripe("POST", `/invoices/${refundFailInvoice.id}/pay`);
    await processed("invoice.paid", refundFailInvoice.id);
    const [refundFailCharge] = (
      await stripe("GET", `/charges?customer=${refundFailCustomer.id}&limit=1`)
    ).data;
    // The test card's refund succeeds first, then fails a little later.
    const failingRefund = await stripe("POST", "/refunds", { charge: refundFailCharge.id });
    await processed("charge.refunded", refundFailCharge.id);
    check(
      ledgerOf(refundFailCustomer.id).join(",") === "earning 2000 pending,reversal -2000 pending",
      "the refund reverses the commission in full",
    );
    await waitFor("the refund to fail", async () => {
      const refund = await stripe("GET", `/refunds/${failingRefund.id}`);
      return refund.status === "failed";
    });
    // Stripe sends more than one charge.refund.updated for the refund; wait for the one that
    // reports it failed.
    await waitFor("the failed refund's charge.refund.updated", () =>
      db(
        `select 1 from billing_events where provider = 'stripe' and event_type = 'charge.refund.updated' and object_id = '${failingRefund.id}' and status = 'processed' and outcome->>'result' = 'restored' limit 1`,
      ),
    );
    const failedCharge = await stripe("GET", `/charges/${refundFailCharge.id}`);
    console.info(
      `  the charge after the failed refund: amount_refunded ${failedCharge.amount_refunded}, refunded ${failedCharge.refunded}`,
    );
    check(
      ledgerOf(refundFailCustomer.id).join(",") ===
        "earning 2000 pending,reversal -2000 void refund_failed",
      "charge.refund.updated (failed) voids the reversal: the commission is back",
    );

    console.info("\nALL STRIPE CHECKS PASSED");
  });
  test("recording a replay fixture of the order lifecycle", async () => {
    test.skip(!process.env.RECORD_FIXTURE, "no fixture recording configured");
    // Recorded before cleanup removes the Stripe objects its API reads need
    // (see apps/app/test/recorded).
    const appDir = fileURLToPath(new URL("../../apps/app", import.meta.url));
    execFileSync("pnpm", ["exec", "tsx", "test/recorded/record.ts"], {
      cwd: appDir,
      stdio: "inherit",
      env: {
        ...process.env,
        PROVIDER: "stripe",
        SCENARIO:
          "Stripe order lifecycle: test clock renewals under each duration, trials, refunds, cancellation, dispute",
        EVENTS_FILE: process.env.RECORD_EVENTS,
        WEBHOOK_PATH: "/api/webhooks/billing/stripe",
        SINCE: lifecycleStartedAt,
        PARTNER_EMAILS: "hal@example.com,fay@example.com,max@example.com",
        LIVE_DATABASE_URL: process.env.RECORD_DATABASE_URL,
        TEST_DATABASE_URL: process.env.RECORD_DATABASE_URL,
        OUT: process.env.RECORD_FIXTURE,
        STRIPE_API_KEY: KEY,
      },
    });
  });
  test.afterAll(async () => {
    if (failed) {
      // What each browser was looking at, and the money state, to debug the failure from CI logs.
      for (const [name, page] of Object.entries(pages)) {
        const text = await page
          .locator("body")
          .innerText({ timeout: 5000 })
          .catch(() => "");
        console.error(`\n-- ${name} page: ${page.url()}\n${text.slice(0, 2500)}`);
        // Stripe Checkout draws its form in iframes; their text carries validation errors.
        for (const frame of page.frames().slice(1)) {
          const frameText = await frame
            .locator("body")
            .innerText({ timeout: 3000 })
            .catch(() => "");
          if (frameText.trim()) {
            console.error(
              `   [frame ${frame.url().slice(0, 60)}] ${frameText.replace(/\s+/g, " ").slice(0, 800)}`,
            );
          }
        }
      }
      try {
        console.error(
          `\n-- commissions by partner and state\n${db(
            "select p.name, e.kind, e.state, sum(e.amount) from commission_entries e join partners p on p.id = e.partner_id group by 1, 2, 3 order by 1",
          )}`,
        );
        console.error(
          `\n-- payout settings\n${db("select payout_day, payout_minimums from settings")}`,
        );
      } catch {}
    }
    await browser.close();
    // Clean up what this run created in Stripe.
    for (const id of created.subscriptions)
      await stripe("DELETE", `/subscriptions/${id}`).catch(() => {});
    for (const id of created.testClocks)
      await stripe("DELETE", `/test_helpers/test_clocks/${id}`).catch(() => {});
    for (const id of created.customers) await stripe("DELETE", `/customers/${id}`).catch(() => {});
    for (const id of created.promotionCodes)
      await stripe("POST", `/promotion_codes/${id}`, { active: "false" }).catch(() => {});
    // The app creates the coupon, so a run that fails early may not have recorded it yet.
    try {
      for (const id of db(
        `select coupon_id from programs where name like '${RUN}%' and coupon_id is not null`,
      ).split("\n")) {
        if (id && !created.coupons.includes(id)) created.coupons.push(id);
      }
    } catch {
      console.warn("could not read program coupons from the database");
    }
    for (const id of created.coupons) await stripe("DELETE", `/coupons/${id}`).catch(() => {});
    for (const id of created.products)
      await stripe("POST", `/products/${id}`, { active: "false" }).catch(() => {});
    console.info(`\ncleaned up Stripe objects of ${RUN}`);
  });
});
