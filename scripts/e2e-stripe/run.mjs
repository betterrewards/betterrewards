// End-to-end money path against a real Stripe test account: click → customer → payment →
// commission → approval → payout batch (CSV) → marked paid → partner emailed. Plus attribution
// by promotion code (subscription) and a refund after approval (commission unchanged, Q4).
// Runs against the compose stack, with Stripe webhooks forwarded by the Stripe CLI. Every
// Stripe object it creates is named `br-e2e-…` and cleaned up at the end. See README.md.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/node_modules/`);
const { chromium } = require("playwright-core");

const APP = process.env.APP_URL ?? "http://localhost:3200";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8225";
const KEY = process.env.STRIPE_API_KEY ?? "";
const PG = process.env.POSTGRES_CONTAINER ?? "br-e2e-postgres-1";
const RUN = `br-e2e-${Date.now().toString(36)}`;
if (!/^(sk|rk)_test_/.test(KEY)) throw new Error("STRIPE_API_KEY must be a test-mode key");

const db = (query) =>
  execFileSync(
    "docker",
    ["exec", PG, "psql", "-U", "betterrewards", "-d", "betterrewards", "-tAc", query],
    {
      env: process.env,
    },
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
    await sleep(3000);
  }
}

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
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const started = new Date();
/** @type {Record<string, import("playwright-core").Page>} */
const pages = {};

try {
  const owner = await (await browser.newContext({ locale: "en-US" })).newPage();
  const partner = await (await browser.newContext({ locale: "en-US" })).newPage();
  Object.assign(pages, { owner, partner });

  step("owner: setup wizard (brand, Stripe catalog, first program)");
  await signIn(owner, "owner@acme.example.com");
  await owner.waitForURL(/\/admin\/onboarding/);
  check(true, "a new owner starts in the setup wizard");
  const product = await stripe("POST", "/products", { name: `${RUN} plan` });
  created.products.push(product.id);
  const oneTime = await stripe("POST", "/prices", {
    product: product.id,
    currency: "usd",
    unit_amount: 10_000,
  });
  const monthly = await stripe("POST", "/prices", {
    product: product.id,
    currency: "usd",
    unit_amount: 5_000,
    "recurring[interval]": "month",
  });
  await owner.fill("#ob-name", "Acme");
  await owner.fill("#ob-website", "https://www.saas.example.com/");
  // The wizard suggests a $100 minimum payout; this run pays $36.25, so lower it to $10.
  await owner.click('summary:has-text("Payout schedule & partner terms")');
  await owner.locator('#ob-minimums input[aria-label="Amount"]').first().fill("10");
  await owner.click('button:has-text("Save & continue")');
  await owner.waitForURL(/step=billing/);
  await owner.click('button:has-text("Import products")');
  await waitFor("catalog import", () =>
    db(`select id from stripe_products where id = '${product.id}'`),
  );
  check(true, "Stripe product imported into the catalog");
  await owner.locator("button", { hasText: /^(Continue|Skip for now)$/ }).click();
  await owner.waitForURL(/step=program/);
  await field(owner, "Name").fill(`${RUN} Starter`);
  await field(owner, "Landing page URL").fill("https://www.saas.example.com/");
  await owner.click('button:has-text("Create program & continue")');
  await owner.waitForURL(/step=install/);
  await owner.locator("button", { hasText: /^(Continue|Skip for now)$/ }).click();
  await owner.waitForURL(/step=payouts/);
  await owner.locator("button", { hasText: /^(Continue|Skip, use manual payouts)$/ }).click();
  await owner.waitForURL(/step=launch/);
  await owner
    .locator("button", { hasText: /^(Enter admin dashboard|Finish later, go to the dashboard)$/ })
    .click();
  await owner.waitForURL(/\/admin\/?$/);
  check(
    db("select onboarding_completed_at is not null from settings") === "t",
    "setup wizard finished, owner in the dashboard",
  );

  step("owner: program with a 10% customer discount, partner added");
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
  await owner.locator(`label:has-text("${RUN} plan") input[type="checkbox"]`).check();
  await owner.locator('form button[type="submit"]').first().click();
  await waitFor("program saved", () =>
    db(`select stripe_coupon_id from programs where name = '${RUN} Pro'`),
  );
  const program = db(
    `select id || '|' || coalesce(stripe_coupon_id, '') from programs where name = '${RUN} Pro'`,
  ).split("|");
  const programId = program[0];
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
  const partnerId = await waitFor("approved partner", () =>
    db(
      `select id from partners where email = 'erin@example.com' and program_id = '${programId}' and status = 'approved'`,
    ),
  );
  const referralCode = db(
    `select code from referral_codes where partner_id = '${partnerId}' limit 1`,
  );
  const promo = await waitFor("promotion code", () =>
    db(
      `select code || '|' || stripe_promotion_code_id from promotion_codes where partner_id = '${partnerId}'`,
    ),
  );
  const [promoCode, promoId] = promo.split("|");
  created.promotionCodes.push(promoId);
  check(
    Boolean(referralCode) && Boolean(promoId),
    `referral code and Stripe promotion code ${promoCode}`,
  );
  await mailTo("erin@example.com", started, /Welcome to/);
  check(true, "partner welcomed by email");

  step("partner: setup wizard (profile, payout method)");
  await signIn(partner, "erin@example.com");
  await partner.waitForURL(/\/portal\/onboarding/);
  check(true, "a new partner starts in the setup wizard");
  // Manual review is the default, so the profile needs a plan, a channel and proof.
  await partner.fill("#profile-display-name", "Erin Example");
  await partner.fill("#profile-bio", "A weekly SaaS newsletter and YouTube reviews for founders.");
  await partner
    .locator('input[aria-label="Channel URL"]')
    .first()
    .fill("https://news.example.com/erin");
  await partner.click('button:has-text("Add proof link")');
  await partner.locator('input[placeholder="e.g. Media kit"]').first().fill("Media kit");
  await partner
    .locator('input[placeholder="https://notion.so/your-media-kit"]')
    .first()
    .fill("https://news.example.com/media-kit");
  await partner.click('button:has-text("Save & continue")');
  await partner.waitForURL(/step=(program|payout)/);
  if (partner.url().includes("step=program")) {
    await partner.click('button:has-text("Continue")');
    await partner.waitForURL(/step=payout/);
  }
  await partner.selectOption("#ob-payee-method", "wise");
  await partner.fill("#ob-payee-details", "erin@wise.example.com");
  await partner.click('form button:has-text("Save & continue")');
  await waitFor("payee saved", () => db("select count(*) from payee_details") !== "0", 15_000);
  await partner.waitForURL(/step=share/);
  await partner.click('button:has-text("Enter partner portal")');
  await partner.waitForURL(/\/portal\/?$/);
  check(true, "setup wizard finished, partner in the portal");

  step("visitor clicks the link; the SDK writes the click id onto the Stripe customer");
  const click = await (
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

  const customer = await stripe("POST", "/customers", {
    name: `${RUN} click customer`,
    email: `${RUN}-click@example.com`,
    "metadata[betterrewards_referral]": click.clickId,
    payment_method: "pm_card_visa",
    "invoice_settings[default_payment_method]": "pm_card_visa",
  });
  created.customers.push(customer.id);

  step("payment by invoice is attributed to the click");
  // `price` on older API versions, `pricing[price]` on newer ones.
  await stripe("POST", "/invoiceitems", { customer: customer.id, price: oneTime.id }).catch(() =>
    stripe("POST", "/invoiceitems", { customer: customer.id, "pricing[price]": oneTime.id }),
  );
  let invoice = await stripe("POST", "/invoices", {
    customer: customer.id,
    collection_method: "charge_automatically",
    pending_invoice_items_behavior: "include",
    auto_advance: "false",
  });
  invoice = await stripe("POST", `/invoices/${invoice.id}/finalize`);
  invoice = await stripe("POST", `/invoices/${invoice.id}/pay`);
  check(invoice.status === "paid", "Stripe invoice paid ($100.00)");
  const first = await waitFor("commission from the invoice", () =>
    db(
      `select amount || '|' || state from commission_entries where partner_id = '${partnerId}' and kind = 'earning' order by created_at limit 1`,
    ),
  );
  check(first.startsWith("2500|"), `commission 25% = $25.00 (${first})`);
  check(
    db(
      `select source from referrals where partner_id = '${partnerId}' and stripe_customer_id = '${customer.id}'`,
    ) === "click",
    "referral source: click",
  );

  await owner.goto(`${APP}/admin/conversions`);
  await owner.waitForSelector(`text=${RUN} plan`);
  check(
    await owner.locator("tr", { hasText: "Erin Example" }).first().isVisible(),
    "conversions list shows the sale and what was sold",
  );

  step("subscription with the partner's promotion code is attributed to the code");
  const promoCustomer = await stripe("POST", "/customers", {
    name: `${RUN} promo customer`,
    email: `${RUN}-promo@example.com`,
    payment_method: "pm_card_visa",
    "invoice_settings[default_payment_method]": "pm_card_visa",
  });
  created.customers.push(promoCustomer.id);
  const subscription = await stripe("POST", "/subscriptions", {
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
  const second = await waitFor("commission from the subscription", () =>
    db(
      `select e.amount from commission_entries e join referrals r on r.id = e.referral_id where r.stripe_customer_id = '${promoCustomer.id}' and e.kind = 'earning'`,
    ),
  );
  check(second === "1125", `commission 25% of $45.00 after the 10% discount = $11.25 (${second})`);
  check(
    db(`select source from referrals where stripe_customer_id = '${promoCustomer.id}'`) ===
      "promotion_code",
    "referral source: promotion code",
  );

  await mailTo("erin@example.com", started, /You earned \$25\.00 /);
  check(true, "partner emailed about the first sale");

  step("a partner buying through their own link earns nothing");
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
    db(`select count(*) from referrals where stripe_customer_id = '${selfCustomer.id}'`) === "0",
    "no referral and no commission for a self-purchase",
  );

  step("a partner with no payout method is held out of the batch and told");
  await owner.goto(`${APP}/admin/partners`);
  await owner.click('button:has-text("Add partner")');
  await owner.fill("#p-name", "Nia NoMethod");
  await owner.fill("#p-email", "nia@example.com");
  await owner.selectOption("#p-program", programId);
  await owner.locator('form button[type="submit"]').first().click();
  const niaId = await waitFor("second partner", () =>
    db("select id from partners where email = 'nia@example.com' and status = 'approved'"),
  );
  const niaCode = db(`select code from referral_codes where partner_id = '${niaId}' limit 1`);
  const niaClick = await (
    await fetch(`${APP}/api/track/click`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code: niaCode, url: `https://www.saas.example.com/?via=${niaCode}` }),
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

  step("hold period elapses; commissions are approved");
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

  step("refund after approval does not change the commission (decision Q4)");
  const charges = await stripe("GET", `/charges?customer=${customer.id}`);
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

  step("payout batch, CSV with the payout method, marked paid, partner emailed");
  await owner.goto(`${APP}/admin/payouts`);
  await owner.waitForSelector("tr:has-text('Nia NoMethod') >> text=No payout method");
  check(true, "the batch preview flags the partner with no payout method");
  await owner.click('button:has-text("Create payout batch")');
  const batchId = await waitFor("payout batch", () =>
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
  await owner.fill('[role="dialog"] textarea', `${RUN}-transfer`);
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

  step("partner portal shows the payout");
  await partner.goto(`${APP}/portal/payouts`);
  await partner.waitForSelector("text=$36.25");
  check(true, "portal payouts page shows $36.25 paid");
  await partner.waitForSelector(`td:has-text("${RUN}-transfer")`);
  check(true, "portal shows the payment reference");
  const payoutId = db(`select id from payouts where batch_id = '${batchId}' limit 1`);
  const statement = await partner.request.get(`${APP}/api/payouts/${payoutId}/statement`);
  const statementText = await statement.text();
  check(
    statement.ok() && statementText.includes("Payout statement") && statementText.includes("36.25"),
    "partner can open a payout statement",
  );

  step("analytics show the money");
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

  step("dashboards show the real money");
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
    await topPartners.locator("tr", { hasText: "Erin Example" }).locator("text=$36.25").isVisible(),
    "owner overview ranks the partner with the real commission",
  );

  step("the discount applies only to the program's product");
  const lateCustomer = await stripe("POST", "/customers", {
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
  check(otherPreview === null || otherPreview.total === 5_000, "another product gets no discount");

  step("archiving the program turns its Stripe code off");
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

  console.info("\nALL STRIPE CHECKS PASSED");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
  // What each browser was looking at, and the money state, to debug the failure from CI logs.
  for (const [name, page] of Object.entries(pages)) {
    const text = await page
      .locator("body")
      .innerText({ timeout: 5000 })
      .catch(() => "");
    console.error(`\n-- ${name} page: ${page.url()}\n${text.slice(0, 2500)}`);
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
} finally {
  await browser.close();
  // Clean up what this run created in Stripe.
  for (const id of created.subscriptions)
    await stripe("DELETE", `/subscriptions/${id}`).catch(() => {});
  for (const id of created.customers) await stripe("DELETE", `/customers/${id}`).catch(() => {});
  for (const id of created.promotionCodes)
    await stripe("POST", `/promotion_codes/${id}`, { active: "false" }).catch(() => {});
  // The app creates the coupon, so a run that fails early may not have recorded it yet.
  try {
    for (const id of db(
      `select stripe_coupon_id from programs where name like '${RUN}%' and stripe_coupon_id is not null`,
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
}
