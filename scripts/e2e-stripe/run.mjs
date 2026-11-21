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
  const mail = await mailTo(email, started, /sign-in/i);
  await page.goto(mail.Text.match(/https?:\/\/\S+/)[0]);
  await page.waitForLoadState("networkidle");
  check(true, `${email} signed in`);
}

const field = (page, label) =>
  page
    .locator("div.grid", { has: page.locator(`label:text-is("${label}")`) })
    .locator("input, select, textarea")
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

try {
  const owner = await (await browser.newContext({ locale: "en-US" })).newPage();
  const partner = await (await browser.newContext({ locale: "en-US" })).newPage();

  step("owner: program with a 10% customer discount, partner added");
  await signIn(owner, "owner@acme.example.com");
  await owner.goto(`${APP}/admin/programs`);
  await owner.click('button:has-text("New program")');
  await field(owner, "Name").fill(`${RUN} Pro`);
  await field(owner, "Landing page URL").fill("https://www.saas.example.com/");
  await field(owner, "Percent").fill("25");
  await field(owner, "Pays on").selectOption("lifetime");
  await field(owner, "Hold period (days)").fill("0");
  await owner.locator('label:has-text("Customer discount") input[type="checkbox"]').check();
  await field(owner, "Discount %").fill("10");
  await owner.locator('form button[type="submit"]').first().click();
  await owner.waitForSelector(`text=${RUN} Pro`);
  const program = db(
    `select id || '|' || coalesce(stripe_coupon_id, '') from programs where name = '${RUN} Pro'`,
  ).split("|");
  const programId = program[0];
  check(Boolean(program[1]), "Stripe coupon created for the program discount");
  created.coupons.push(program[1]);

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

  step("partner: payout method in the portal");
  await signIn(partner, "erin@example.com");
  await partner.goto(`${APP}/portal`);
  await partner.selectOption('select[aria-label="Method"]', "wise");
  await partner.fill('textarea[aria-label="Details"]', "erin@wise.example.com");
  await partner.click('form button:has-text("Save")');
  await waitFor("payee saved", () => db("select count(*) from payee_details") !== "0", 15_000);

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

  const product = await stripe("POST", "/products", { name: `${RUN} product` });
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
  const customer = await stripe("POST", "/customers", {
    name: `${RUN} click customer`,
    email: `${RUN}-click@example.com`,
    "metadata[br_click_id]": click.clickId,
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

  step("hold period elapses; commissions are approved");
  await waitFor(
    "both commissions approved",
    () =>
      db(
        `select count(*) from commission_entries where partner_id = '${partnerId}' and state = 'approved'`,
      ) === "2",
  );
  check(true, "approved by the scheduled job");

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
  owner.once("dialog", (dialog) => void dialog.accept(`${RUN}-transfer`));
  await owner.click('button:has-text("Mark paid")');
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
  const paidMail = await mailTo("erin@example.com", started, /Payout sent: 36\.25 USD/);
  check(paidMail.Text.includes(`${RUN}-transfer`), "partner emailed with the reference");

  step("partner portal shows the payout");
  await partner.goto(`${APP}/portal`);
  await partner.waitForSelector("text=$36.25");
  check(true, "portal shows $36.25 paid");

  console.info("\nALL STRIPE CHECKS PASSED");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
  // Clean up what this run created in Stripe.
  for (const id of created.subscriptions)
    await stripe("DELETE", `/subscriptions/${id}`).catch(() => {});
  for (const id of created.customers) await stripe("DELETE", `/customers/${id}`).catch(() => {});
  for (const id of created.promotionCodes)
    await stripe("POST", `/promotion_codes/${id}`, { active: "false" }).catch(() => {});
  for (const id of created.coupons) await stripe("DELETE", `/coupons/${id}`).catch(() => {});
  for (const id of created.products)
    await stripe("POST", `/products/${id}`, { active: "false" }).catch(() => {});
  console.info(`\ncleaned up Stripe objects of ${RUN}`);
}
