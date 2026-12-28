import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import {
  commissionEntries,
  partners,
  referrals,
  settings,
  users,
} from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { signInWithMagicLink } from "../support/auth";
import {
  auditEventCount,
  type Database,
  entryCountForPartner,
  firstCommissionCreatedAt,
  latestPayoutBatchId,
  ledgerTextForCustomer,
  onboardingCompleted,
  paidEntryCountForPartner,
  partnerIdByEmail,
  payeeDetailsCount,
  payoutCountForPartner,
  payoutIdForBatch,
  payoutStatusForBatch,
  processedEventOutcome,
  processedEventResults,
  programCouponId,
  programCouponIdsByNamePrefix,
  programIdByName,
  programStatusById,
  promotionCodeForPartner,
  providerCreatedAtForEvent,
  referralCodeForPartner,
  referralCountForCustomer,
  referralSourceForCustomer,
  referralSubscriptionState,
  webProductExists,
} from "../support/db";
import { env } from "../support/env";
import type { Mailbox } from "../support/mail";
import { eventually } from "../support/poll";
import { idOf, type StripeObject, stripeClient } from "../support/stripe";
import { addPartnerViaUI, createSimpleProgram, field, submitFirstForm } from "../support/ui";

// The money path against a real Stripe test account: click → customer → payment → commission →
// approval → payout batch (CSV) → marked paid → partner emailed. Plus attribution by promotion
// code, a refund after approval (commission unchanged, Q4), one-time payments through Checkout and
// a PaymentIntent, and the order lifecycle on Stripe test clocks: renewals under each commission
// duration, free trials, refunds, cancellation, a dispute and a refund that fails. Checkout's page
// shows an hCaptcha to automated browsers, so its payments are confirmed through the API.
//
// One real lifecycle, in order (test.describe.serial): later phases build on the objects
// earlier ones made in Stripe. Run by e2e/sandbox/stripe.sh, which starts the stack and
// forwards Stripe's webhooks; every Stripe object is named `br-e2e-…` and removed at the end.

const RUN = `br-e2e-${Date.now().toString(36)}`;
const SITE = "https://www.saas.example.com/";
/** `check` (push) stops after the core money path; `lifecycle` (weekly/manual) drives Stripe test clocks. */
const LIFECYCLE = (process.env.TASK ?? "lifecycle") === "lifecycle";
const stripe = stripeClient(process.env.STRIPE_API_KEY ?? "");

/** Ids of the Stripe objects this run made, for cleanup. */
const created = {
  customers: [] as string[],
  products: [] as string[],
  subscriptions: [] as string[],
  coupons: [] as string[],
  promotionCodes: [] as string[],
  /** Deleting a test clock also deletes its customers and subscriptions. */
  testClocks: [] as string[],
};

type Customer = StripeObject<"customer">;
type Clock = StripeObject<"test_helpers.test_clock">;
type Member = { id: string; code: string };
type Subscribed = { customer: string; subscription: string; firstInvoice: string };

/** Records a click for a referral code, as the tracking snippet does. */
async function trackClick(code: string): Promise<string> {
  const response = await fetch(`${env.appUrl}/api/track/click`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
    body: JSON.stringify({ code, url: `${SITE}?via=${code}` }),
  });
  const body: unknown = await response.json();
  const clickId =
    typeof body === "object" && body !== null && "clickId" in body ? String(body.clickId) : "";
  if (!clickId.startsWith("clk_")) throw new Error(`no click for ${code}`);
  return clickId;
}

/** A customer paying by the default test card, optionally carrying a click and on a clock. */
function newCustomer(label: string, extra: Record<string, string> = {}) {
  return stripe.one("customer", "POST", "/customers", {
    name: `${RUN} ${label}`,
    email: `${RUN}-${label.replaceAll(" ", "-")}@example.com`,
    payment_method: "pm_card_visa",
    "invoice_settings[default_payment_method]": "pm_card_visa",
    ...extra,
  });
}

/** A one-off invoice for a price, paid now. `price` on older API versions, `pricing[price]` on newer. */
async function payInvoice(customerId: string, priceId: string) {
  await stripe
    .call("POST", "/invoiceitems", { customer: customerId, price: priceId })
    .catch(() =>
      stripe.call("POST", "/invoiceitems", { customer: customerId, "pricing[price]": priceId }),
    );
  const draft = await stripe.one("invoice", "POST", "/invoices", {
    customer: customerId,
    collection_method: "charge_automatically",
    pending_invoice_items_behavior: "include",
    auto_advance: "false",
  });
  await stripe.one("invoice", "POST", `/invoices/${draft.id}/finalize`);
  return stripe.one("invoice", "POST", `/invoices/${draft.id}/pay`);
}

/**
 * Pays an open Checkout Session with the test card, as `stripe trigger checkout.session.completed`
 * does: the call the hosted page makes, without its hCaptcha. Returns the completed session.
 */
async function payCheckout(session: StripeObject<"checkout.session">, email: string) {
  const card = await stripe.one("payment_method", "POST", "/payment_methods", {
    type: "card",
    "card[token]": "tok_visa",
    "billing_details[name]": "Checkout Buyer",
    "billing_details[email]": email,
  });
  await stripe.call("POST", `/payment_pages/${session.id}/confirm`, {
    payment_method: card.id,
    expected_amount: session.amount_total ?? 0,
  });
  return stripe.one("checkout.session", "GET", `/checkout/sessions/${session.id}`);
}

/** The subscription's paid renewal invoices, oldest first. */
async function renewals(subscriptionId: string) {
  return (await stripe.list("invoice", `/invoices?subscription=${subscriptionId}&limit=20`))
    .filter((inv) => inv.billing_reason === "subscription_cycle" && inv.status === "paid")
    .toSorted((a, b) => a.created - b.created);
}

/** A subscription's nth paid renewal, once Stripe has billed it. */
const nthRenewal = (label: string, subscriptionId: string, index: number) =>
  eventually(label, async () => (await renewals(subscriptionId))[index], 180_000);

/** Cleanup that must not stop the rest of the cleanup. */
const quietly = (call: Promise<unknown>) => call.catch(() => undefined);

test.describe.serial("stripe end-to-end money path", () => {
  let db: Database;
  let mail: Mailbox;
  let owner: Page;
  let partner: Page;
  const started = new Date();

  let product: StripeObject<"product">;
  let oneTime: StripeObject<"price">;
  let monthly: StripeObject<"price">;
  let programId: string;
  let partnerId: string;
  let referralCode: string;
  let promoId: string;
  let customer: Customer;
  let niaId: string;
  let batchId: string;
  let lateCustomer: Customer;
  let otto: Member;
  let lifecycleStartedAt = "";
  let hal: Member;
  let fay: Member;
  let max: Member;
  let clockStart: number;
  let clock: Clock;
  let trialClock: Clock;
  let halSub: Subscribed;
  let faySub: Subscribed;
  let maxSub: Subscribed;
  let upSub: Subscribed;
  let fayTrial: Subscribed;
  let halTrial: Subscribed;

  const ledgerOf = (customerId: string) => ledgerTextForCustomer(db, customerId);
  /** The outcome of a processed Stripe event, as soon as the app has processed it. */
  const processed = (type: string, objectId: string) =>
    eventually(
      `${type} for ${objectId}`,
      () => processedEventOutcome(db, "stripe", type, objectId),
      180_000,
    );

  /** Creates a program from the admin form; its id. */
  async function createProgram(input: {
    name: string;
    percent: number;
    paysOn: string;
    months?: number;
    holdDays: number;
  }) {
    await createSimpleProgram(owner, { ...input, destinationUrl: SITE });
    return eventually(`program ${input.name}`, () => programIdByName(db, input.name));
  }

  /** Adds an approved partner to a program from the admin form; its id and link code. */
  async function addPartner(name: string, email: string, program: string): Promise<Member> {
    await addPartnerViaUI(owner, { name, email, programId: program });
    const id = await eventually(`partner ${name}`, () => partnerIdByEmail(db, email, program));
    const code = await referralCodeForPartner(db, id);
    if (!code) throw new Error(`${name} has no referral code`);
    return { id, code };
  }

  /** A subscription to the monthly price for a new customer who clicked `member`'s link. */
  async function subscribe(
    label: string,
    member: Member,
    options: { onClock?: Clock; trialDays?: number } = {},
  ): Promise<Subscribed> {
    const clickId = await trackClick(member.code);
    const buyer = await newCustomer(label, {
      test_clock: (options.onClock ?? clock).id,
      "metadata[betterrewards_referral]": clickId,
    });
    const sub = await stripe.one("subscription", "POST", "/subscriptions", {
      customer: buyer.id,
      "items[0][price]": monthly.id,
      ...(options.trialDays ? { trial_period_days: options.trialDays } : {}),
    });
    return { customer: buyer.id, subscription: sub.id, firstInvoice: idOf(sub.latest_invoice) };
  }

  /** Moves both clocks and waits until Stripe has billed and settled what fell due. */
  async function advanceClock(days: number) {
    for (const id of [clock.id, trialClock.id]) {
      await stripe.call("POST", `/test_helpers/test_clocks/${id}/advance`, {
        frozen_time: clockStart + days * 86_400,
      });
    }
    for (const id of [clock.id, trialClock.id]) {
      await expect
        .poll(
          async () =>
            (await stripe.one("test_helpers.test_clock", "GET", `/test_helpers/test_clocks/${id}`))
              .status,
          { message: `test clock ${id} at +${days} days`, timeout: 300_000, intervals: [3000] },
        )
        .toBe("ready");
    }
  }

  test.beforeAll(async ({ browser, db: shared, mail: inbox }) => {
    db = shared;
    mail = inbox;
    owner = await (await browser.newContext()).newPage();
    partner = await (await browser.newContext()).newPage();
  });

  test("owner: seeded brand, Stripe catalog imported", async () => {
    product = await stripe.one("product", "POST", "/products", { name: `${RUN} plan` });
    created.products.push(product.id);
    oneTime = await stripe.one("price", "POST", "/prices", {
      product: product.id,
      currency: "usd",
      unit_amount: 10_000,
    });
    monthly = await stripe.one("price", "POST", "/prices", {
      product: product.id,
      currency: "usd",
      unit_amount: 5_000,
      "recurring[interval]": "month",
    });
    // The setup wizards are covered by the app suite: seed their result here.
    await db
      .update(settings)
      .set({
        businessName: "Acme",
        websiteUrl: SITE,
        payoutMinimums: { usd: 1000 },
        onboardingCompletedAt: new Date(),
      })
      .where(eq(settings.id, 1));
    await signInWithMagicLink(owner, mail, env.ownerEmail);
    await expect(owner).toHaveURL(/\/admin\/?$/);
    expect(await onboardingCompleted(db)).toBe(true);
    await owner.goto("/admin/stripe");
    await owner.getByRole("button", { name: "Import products" }).click();
    await expect.poll(() => webProductExists(db, product.id)).toBe(true);
  });

  test("owner: program with a 10% customer discount, partner added", async () => {
    await owner.goto("/admin/programs");
    await owner.getByRole("button", { name: "New program" }).click();
    await field(owner, "Name").fill(`${RUN} Pro`);
    await field(owner, "Landing page URL").fill(SITE);
    await field(owner, "Percent").fill("25");
    await field(owner, "Pays on").selectOption("lifetime");
    await owner.locator("summary", { hasText: "Advanced terms" }).click();
    await field(owner, "Hold period (days)").fill("0");
    await owner.getByLabel(/customer discount/i).check();
    await field(owner, "Discount %").fill("10");
    // Products are grouped by billing period, one select per store: add the Stripe product from
    // the first period it shows under (a Stripe product covers all of its periods).
    const planOption = owner.locator("option", { hasText: `${RUN} plan` });
    await owner
      .locator("select", { has: planOption })
      .first()
      .selectOption((await planOption.first().getAttribute("value")) ?? "");
    await submitFirstForm(owner);
    const couponId = await eventually("the program's coupon", () =>
      programCouponId(db, `${RUN} Pro`),
    );
    programId = await eventually("the program", () => programIdByName(db, `${RUN} Pro`));
    created.coupons.push(couponId);
    const coupon = await stripe.one("coupon", "GET", `/coupons/${couponId}?expand[]=applies_to`);
    expect(coupon.applies_to?.products, "the coupon only applies to the program's product").toEqual(
      [product.id],
    );

    const erin = await addPartner("Erin Example", "erin@example.com", programId);
    partnerId = erin.id;
    referralCode = erin.code;
    const promo = await eventually("promotion code", () => promotionCodeForPartner(db, partnerId));
    promoId = promo.externalId;
    created.promotionCodes.push(promoId);
    await mail.waitFor("erin@example.com", started, /Welcome to/);
  });

  test("partner: saves a payout method in the portal", async () => {
    // An account whose own setup is done (the app suite covers the partner wizard), linked to
    // the partner row as the sign-in hook would.
    await db
      .insert(users)
      .values({
        id: "usr_e2e_erin",
        email: "erin@example.com",
        name: "Erin Example",
        role: "partner",
        onboardingCompletedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [users.email, users.tenantId],
        set: { name: "Erin Example", role: "partner", onboardingCompletedAt: new Date() },
      });
    await db
      .update(partners)
      .set({ userId: "usr_e2e_erin" })
      .where(eq(partners.email, "erin@example.com"));
    await signInWithMagicLink(partner, mail, "erin@example.com");
    await expect(partner).toHaveURL(/\/portal\/?$/);
    await partner.goto("/portal/account?tab=payout");
    const method = partner.getByLabel("Method", { exact: true });
    await method.selectOption("wise");
    await partner.getByLabel(/wise email/i).fill("erin@wise.example.com");
    await partner
      .locator("form", { has: method })
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect.poll(() => payeeDetailsCount(db)).toBeGreaterThan(0);
  });

  test("a visitor's click is written onto the Stripe customer and the invoice is attributed to it", async () => {
    const clickId = await trackClick(referralCode);
    customer = await newCustomer("click customer", { "metadata[betterrewards_referral]": clickId });
    created.customers.push(customer.id);

    const invoice = await payInvoice(customer.id, oneTime.id);
    expect(invoice.status).toBe("paid");
    await expect
      .poll(() => ledgerOf(customer.id), { timeout: 180_000 })
      .toEqual(["earning 2500 pending"]);
    expect(await referralSourceForCustomer(db, customer.id)).toBe("click");

    await owner.goto("/admin/conversions");
    await expect(owner.getByRole("row", { name: /Erin Example/ }).first()).toContainText(
      `${RUN} plan`,
    );
  });

  test("a subscription with the partner's promotion code is attributed to the code", async () => {
    const promoCustomer = await newCustomer("promo customer");
    created.customers.push(promoCustomer.id);
    const subscription = await stripe
      .one("subscription", "POST", "/subscriptions", {
        customer: promoCustomer.id,
        "items[0][price]": monthly.id,
        "discounts[0][promotion_code]": promoId,
      })
      .catch(() =>
        stripe.one("subscription", "POST", "/subscriptions", {
          customer: promoCustomer.id,
          "items[0][price]": monthly.id,
          promotion_code: promoId,
        }),
      );
    created.subscriptions.push(subscription.id);
    // 25% of $45.00 after the 10% discount.
    await expect
      .poll(() => ledgerOf(promoCustomer.id), { timeout: 180_000 })
      .toEqual(["earning 1125 pending"]);
    expect(await referralSourceForCustomer(db, promoCustomer.id)).toBe("promotion_code");
    await mail.waitFor("erin@example.com", started, /You earned \$25\.00 /);
  });

  test("a partner buying through their own link earns nothing", async () => {
    const ownClick = await trackClick(referralCode);
    const selfCustomer = await stripe.one("customer", "POST", "/customers", {
      name: `${RUN} self purchase`,
      email: "erin+own-store@example.com",
      "metadata[betterrewards_referral]": ownClick,
      payment_method: "pm_card_visa",
      "invoice_settings[default_payment_method]": "pm_card_visa",
    });
    created.customers.push(selfCustomer.id);
    const selfSubscription = await stripe.one("subscription", "POST", "/subscriptions", {
      customer: selfCustomer.id,
      "items[0][price]": monthly.id,
    });
    created.subscriptions.push(selfSubscription.id);
    await expect
      .poll(() => auditEventCount(db, "referral.self_blocked"), { timeout: 180_000 })
      .toBeGreaterThan(0);
    expect(await referralCountForCustomer(db, selfCustomer.id)).toBe(0);
  });

  test("a partner with no payout method is held out of the batch", async () => {
    const nia = await addPartner("Nia NoMethod", "nia@example.com", programId);
    niaId = nia.id;
    const niaCustomer = await newCustomer("nia customer", {
      "metadata[betterrewards_referral]": await trackClick(nia.code),
    });
    created.customers.push(niaCustomer.id);
    const niaSubscription = await stripe.one("subscription", "POST", "/subscriptions", {
      customer: niaCustomer.id,
      "items[0][price]": monthly.id,
    });
    created.subscriptions.push(niaSubscription.id);
    await expect.poll(() => entryCountForPartner(db, niaId), { timeout: 180_000 }).toBe(1);
  });

  test("the hold period elapses and the scheduled job approves the commissions", async () => {
    await expect
      .poll(async () => [await approvedCount(db, partnerId), await approvedCount(db, niaId)], {
        timeout: 180_000,
      })
      .toEqual([2, 1]);
    await mail.waitFor("erin@example.com", started, /Commissions approved/);
  });

  test("a refund after approval does not change the commission (decision Q4)", async () => {
    const [charge] = await stripe.list("charge", `/charges?customer=${customer.id}`);
    await stripe.call("POST", "/refunds", { charge: idOf(charge) });
    await processed("charge.refunded", idOf(charge));
    expect(await ledgerOf(customer.id)).toEqual(["earning 2500 approved"]);
  });

  test("payout batch: CSV with the payout method, marked paid, partner emailed", async () => {
    await owner.goto("/admin/payouts");
    await expect(owner.getByRole("row", { name: /Nia NoMethod/ })).toContainText(
      "No payout method",
    );
    await owner.getByRole("button", { name: /Create payout batch/ }).click();
    batchId = await eventually("payout batch", () => latestPayoutBatchId(db));
    await owner.reload();
    const csv = await (await owner.request.get(`/api/admin/payout-batches/${batchId}/csv`)).text();
    const row = csv.split("\r\n").find((line) => line.includes("erin@example.com")) ?? "";
    expect(row, "CSV row: $36.25 to Erin via Wise").toContain(",USD,36.25,3625,");
    expect(row).toContain("erin@wise.example.com");

    await owner.getByRole("button", { name: "Mark paid" }).click();
    const reference = owner.getByRole("dialog").getByRole("textbox", { name: "Payment reference" });
    await reference.fill(`${RUN}-transfer`);
    await reference.press("Enter");
    await expect.poll(() => payoutStatusForBatch(db, batchId)).toEqual(["paid"]);
    expect(await paidEntryCountForPartner(db, partnerId)).toBe(2);
    expect(await payoutCountForPartner(db, niaId), "no payout for the partner with no method").toBe(
      0,
    );
    await mail.waitFor("nia@example.com", started, /Add a payout method/);
    const paid = await mail.waitFor("erin@example.com", started, /Payout sent: \$36\.25/);
    expect(paid.Text).toContain(`${RUN}-transfer`);
  });

  test("the partner portal shows the payout and its statement", async () => {
    await partner.goto("/portal/payouts");
    await expect(partner.getByText("$36.25").first()).toBeVisible();
    await expect(partner.getByRole("cell", { name: `${RUN}-transfer` })).toBeVisible();
    const payoutId = await payoutIdForBatch(db, batchId);
    const statement = await partner.request.get(`/api/payouts/${payoutId}/statement`);
    expect(statement.ok()).toBe(true);
    const text = await statement.text();
    expect(text).toContain("Payout statement");
    expect(text).toContain("36.25");
  });

  test("analytics and dashboards show the real money", async () => {
    await owner.goto("/admin/analytics");
    await expect(owner.getByRole("row", { name: /Erin Example/ }).first()).toContainText("$36.25");
    await partner.goto("/portal/analytics");
    await expect(
      partner.getByRole("row", { name: new RegExp(`${RUN} Pro`) }).first(),
    ).toContainText("$36.25");
    await partner.goto("/portal");
    const recent = partner.locator("section", {
      has: partner.getByRole("heading", { name: "Recent commissions" }),
    });
    await expect(recent.getByText("$25.00").first()).toBeVisible();
    await expect(recent.getByText("$11.25").first()).toBeVisible();
    await owner.goto("/admin");
    const topPartners = owner.locator("section", {
      has: owner.getByRole("heading", { name: "Top partners" }),
    });
    await expect(topPartners.getByRole("row", { name: /Erin Example/ })).toContainText("$36.25");
  });

  test("the discount applies only to the program's product", async () => {
    lateCustomer = await newCustomer("late customer");
    created.customers.push(lateCustomer.id);
    const otherProduct = await stripe.one("product", "POST", "/products", { name: `${RUN} other` });
    created.products.push(otherProduct.id);
    const otherPrice = await stripe.one("price", "POST", "/prices", {
      product: otherProduct.id,
      currency: "usd",
      unit_amount: 5_000,
      "recurring[interval]": "month",
    });
    const previewFor = (price: string) =>
      stripe.one("invoice", "POST", "/invoices/create_preview", {
        customer: lateCustomer.id,
        "subscription_details[items][0][price]": price,
        "discounts[0][promotion_code]": promoId,
      });
    expect((await previewFor(monthly.id)).total, "program product: 10% off").toBe(4_500);
    // Stripe either refuses the code for another product or applies no discount.
    const otherTotal = await previewFor(otherPrice.id).then(
      (preview) => preview.total,
      () => 5_000,
    );
    expect(otherTotal, "another product gets no discount").toBe(5_000);
  });

  // One-time payments have no invoice: they earn from the Checkout Session, or from the
  // PaymentIntent when there is no session either. A 30-day hold keeps these pending.
  test("a one-time Checkout payment earns once, and its refunds reverse it", async () => {
    const program = await createProgram({
      name: `${RUN} Once`,
      percent: 20,
      paysOn: "first_payment",
      holdDays: 30,
    });
    otto = await addPartner("Otto Onetime", "otto@example.com", program);
    const session = await payCheckout(
      await stripe.one("checkout.session", "POST", "/checkout/sessions", {
        mode: "payment",
        "line_items[0][price]": oneTime.id,
        "line_items[0][quantity]": 1,
        "metadata[betterrewards_referral]": await trackClick(otto.code),
        success_url: SITE,
      }),
      `${RUN}-checkout@example.com`,
    );
    expect(session.payment_status).toBe("paid");
    expect(session.customer, "a guest: Stripe creates no customer").toBeNull();
    const buyer = `guest:${session.id}`;
    const paymentIntent = idOf(session.payment_intent);

    await processed("checkout.session.completed", session.id);
    // Stripe also reports the session's PaymentIntent: the same money, earned only once.
    expect(await processed("payment_intent.succeeded", paymentIntent)).toMatchObject({
      result: "skipped",
      reason: "handled_by_checkout",
    });
    expect(await ledgerOf(buyer), "20% of $100.00").toEqual(["earning 2000 pending"]);
    expect(await referralSourceForCustomer(db, buyer)).toBe("click");

    await stripe.call("POST", "/refunds", { payment_intent: paymentIntent, amount: 2_500 });
    await expect
      .poll(() => ledgerOf(buyer), { message: "a quarter refunded", timeout: 180_000 })
      .toEqual(["earning 2000 pending", "reversal -500 pending"]);
    await stripe.call("POST", "/refunds", { payment_intent: paymentIntent });
    await expect
      .poll(() => ledgerOf(buyer), { message: "the rest refunded", timeout: 180_000 })
      .toEqual(["earning 2000 pending", "reversal -500 pending", "reversal -1500 pending"]);
  });

  test("a one-time PaymentIntent without Checkout (Elements) earns", async () => {
    const paymentIntent = await stripe.one("payment_intent", "POST", "/payment_intents", {
      amount: 10_000,
      currency: "usd",
      confirm: true,
      payment_method: "pm_card_visa",
      "automatic_payment_methods[enabled]": true,
      "automatic_payment_methods[allow_redirects]": "never",
      "metadata[betterrewards_referral]": await trackClick(otto.code),
    });
    expect(paymentIntent.status).toBe("succeeded");
    await processed("payment_intent.succeeded", paymentIntent.id);
    expect(await ledgerOf(`guest:${paymentIntent.id}`)).toEqual(["earning 2000 pending"]);
  });

  test("archiving the program turns its Stripe code off and stops its links", async () => {
    const archivedAt = new Date();
    await owner.goto("/admin/programs");
    await owner
      .locator("section", { hasText: `${RUN} Pro` })
      .getByRole("button", { name: "Archive" })
      .click();
    await owner
      .getByRole("dialog")
      .getByRole("button", { name: `Archive ${RUN} Pro` })
      .click();
    await expect.poll(() => programStatusById(db, programId)).toBe("archived");
    await expect
      .poll(
        async () =>
          (await stripe.one("promotion_code", "GET", `/promotion_codes/${promoId}`)).active,
        {
          timeout: 30_000,
        },
      )
      .toBe(false);
    const closedClick = await fetch(`${env.appUrl}/api/track/click`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code: referralCode }),
    });
    expect(closedClick.status, "the archived program's link records no click").toBe(404);
    await mail.waitFor("erin@example.com", archivedAt, /has ended/);
    const refused = await stripe
      .one("subscription", "POST", "/subscriptions", {
        customer: lateCustomer.id,
        "items[0][price]": monthly.id,
        "discounts[0][promotion_code]": promoId,
      })
      .then(
        (late) => {
          created.subscriptions.push(late.id);
          return false;
        },
        () => true,
      );
    expect(refused, "Stripe refuses the code at checkout").toBe(true);
    // The order lifecycle starts here (the replay fixture records from this point).
    lifecycleStartedAt = new Date().toISOString();
  });

  // ---------------------------------------------------------------------- the order lifecycle
  // A 30-day hold keeps these commissions pending, so refunds and disputes reverse them (after
  // approval they are frozen, decision Q4, covered above).

  test.describe("order lifecycle on Stripe test clocks", () => {
    test.skip(!LIFECYCLE, "TASK=check stops before the test-clock lifecycle");

    test("programs for each commission duration, with a 30-day hold", async () => {
      const lifetime = await createProgram({
        name: `${RUN} Lifetime`,
        percent: 20,
        paysOn: "lifetime",
        holdDays: 30,
      });
      const first = await createProgram({
        name: `${RUN} First`,
        percent: 20,
        paysOn: "first_payment",
        holdDays: 30,
      });
      const months = await createProgram({
        name: `${RUN} Months`,
        percent: 20,
        paysOn: "fixed_months",
        months: 2,
        holdDays: 30,
      });
      hal = await addPartner("Hal Lifetime", "hal@example.com", lifetime);
      fay = await addPartner("Fay First", "fay@example.com", first);
      max = await addPartner("Max Months", "max@example.com", months);
    });

    test("subscriptions on a Stripe test clock earn their first commission", async () => {
      clockStart = Math.floor(Date.now() / 1000);
      clock = await stripe.one("test_helpers.test_clock", "POST", "/test_helpers/test_clocks", {
        frozen_time: clockStart,
        name: RUN,
      });
      created.testClocks.push(clock.id);
      // A test clock holds at most three customers: the trials run on a second clock, moved
      // with the first.
      trialClock = await stripe.one(
        "test_helpers.test_clock",
        "POST",
        "/test_helpers/test_clocks",
        {
          frozen_time: clockStart,
          name: `${RUN} trials`,
        },
      );
      created.testClocks.push(trialClock.id);
      halSub = await subscribe("lifetime", hal);
      faySub = await subscribe("first", fay);
      maxSub = await subscribe("months", max);
      // Upgraded mid-period below; it shares the trial clock, which advances with the main one.
      upSub = await subscribe("upgrade", hal, { onClock: trialClock });
      for (const sub of [halSub, faySub, maxSub, upSub]) {
        // First payment: 20% of $50.00, pending.
        await expect
          .poll(() => ledgerOf(sub.customer), { message: sub.customer, timeout: 180_000 })
          .toEqual(["earning 1000 pending"]);
      }
    });

    test("free trials: the $0 trial invoice earns nothing and records no referral", async () => {
      // Fay's program pays on the first payment only: the trial must not use up that payment.
      fayTrial = await subscribe("first-trial", fay, { onClock: trialClock, trialDays: 7 });
      // Hal's buyer cancels during the trial, so the trial ends without a payment.
      halTrial = await subscribe("lifetime-trial", hal, { onClock: trialClock, trialDays: 7 });
      await stripe.call("POST", `/subscriptions/${halTrial.subscription}`, {
        cancel_at_period_end: "true",
      });
      for (const trial of [fayTrial, halTrial]) {
        expect(JSON.stringify(await processed("invoice.paid", trial.firstInvoice))).toContain(
          "nothing_paid",
        );
        expect(await ledgerOf(trial.customer)).toEqual([]);
        expect(await referralCountForCustomer(db, trial.customer)).toBe(0);
      }
    });

    test("first renewal: lifetime and 2-month programs earn, first-payment-only does not", async () => {
      await advanceClock(32);
      const halRenewal = await nthRenewal("Hal's renewal", halSub.subscription, 0);
      const fayRenewal = await nthRenewal("Fay's renewal", faySub.subscription, 0);
      const maxRenewal = await nthRenewal("Max's renewal", maxSub.subscription, 0);

      await processed("invoice.paid", halRenewal.id);
      expect(
        await ledgerOf(halSub.customer),
        "lifetime: the renewal earns, without a cookie",
      ).toEqual(["earning 1000 pending", "earning 1000 pending"]);
      expect(JSON.stringify(await processed("invoice.paid", fayRenewal.id))).toContain(
        "first_payment_only",
      );
      expect(await ledgerOf(faySub.customer)).toHaveLength(1);
      await processed("invoice.paid", maxRenewal.id);
      expect(
        await ledgerOf(maxSub.customer),
        "2 months: a renewal inside the window earns",
      ).toHaveLength(2);
      await expect
        .poll(async () => (await referralSubscriptionState(db, halSub.customer))?.status)
        .toBe("active");
    });

    test("an upgrade mid-period earns on what its proration invoice charges", async () => {
      await processed(
        "invoice.paid",
        (await nthRenewal("the renewal before the upgrade", upSub.subscription, 0)).id,
      );
      const premium = await stripe.one("price", "POST", "/prices", {
        product: product.id,
        currency: "usd",
        unit_amount: 10_000,
        "recurring[interval]": "month",
      });
      const current = await stripe.one(
        "subscription",
        "GET",
        `/subscriptions/${upSub.subscription}`,
      );
      const item = current.items.data[0];
      if (!item) throw new Error("the subscription has no item");
      const upgraded = await stripe.one(
        "subscription",
        "POST",
        `/subscriptions/${upSub.subscription}`,
        {
          "items[0][id]": item.id,
          "items[0][price]": premium.id,
          proration_behavior: "always_invoice",
        },
      );
      const proration = await stripe.one(
        "invoice",
        "GET",
        `/invoices/${idOf(upgraded.latest_invoice)}`,
      );
      await processed("invoice.paid", proration.id);
      expect(
        proration.lines.data.some((line) => line.amount < 0),
        "a credit for the unused time",
      ).toBe(true);
      expect(proration.amount_paid).toBeGreaterThan(0);
      // 20% of what the proration invoice charged.
      expect(await ledgerOf(upSub.customer)).toEqual([
        "earning 1000 pending",
        "earning 1000 pending",
        `earning ${Math.floor(proration.amount_paid * 0.2)} pending`,
      ]);
    });

    test("the trial converts: its first paid invoice earns, a trial cancelled in time does not", async () => {
      const fayTrialPaid = await nthRenewal(
        "the first paid invoice after the trial",
        fayTrial.subscription,
        0,
      );
      await processed("invoice.paid", fayTrialPaid.id);
      expect(fayTrialPaid.amount_paid).toBe(5_000);
      expect(await ledgerOf(fayTrial.customer), "the payment after the trial is the first").toEqual(
        ["earning 1000 pending"],
      );
      const [converted] = await db
        .select({ clickId: referrals.clickId })
        .from(referrals)
        .where(eq(referrals.customerKey, fayTrial.customer));
      expect(converted?.clickId, "attributed to the click from before the trial").toBeTruthy();

      await expect
        .poll(
          async () =>
            (await stripe.one("subscription", "GET", `/subscriptions/${halTrial.subscription}`))
              .status,
          {
            timeout: 180_000,
          },
        )
        .toBe("canceled");
      await processed("customer.subscription.deleted", halTrial.subscription);
      expect(await renewals(halTrial.subscription)).toEqual([]);
      expect(await ledgerOf(halTrial.customer)).toEqual([]);
      expect(await referralCountForCustomer(db, halTrial.customer)).toBe(0);
    });

    test("refunds before approval reverse the commission", async () => {
      const halCharges = (
        await stripe.list("charge", `/charges?customer=${halSub.customer}&limit=10`)
      )
        .filter((charge) => charge.paid)
        .toSorted((a, b) => a.created - b.created);
      const [firstCharge, renewalCharge] = halCharges;
      if (!firstCharge || !renewalCharge)
        throw new Error("expected the first payment and the renewal");

      await stripe.call("POST", "/refunds", { charge: renewalCharge.id });
      await processed("charge.refunded", renewalCharge.id);
      expect(await ledgerOf(halSub.customer), "a full refund of the renewal").toEqual([
        "earning 1000 pending",
        "earning 1000 pending",
        "reversal -1000 pending",
      ]);
      await stripe.call("POST", "/refunds", { charge: firstCharge.id, amount: 2500 });
      await processed("charge.refunded", firstCharge.id);
      expect(await ledgerOf(halSub.customer), "half refund of the first payment").toEqual([
        "earning 1000 pending",
        "earning 1000 pending",
        "reversal -1000 pending",
        "reversal -500 pending",
      ]);
    });

    test("cancelling a subscription ends the referral and stops renewals", async () => {
      await stripe.call("DELETE", `/subscriptions/${halSub.subscription}`);
      await expect
        .poll(() => referralSubscriptionState(db, halSub.customer), { timeout: 180_000 })
        .toEqual({ status: "canceled", ended: true });
    });

    test("second renewal: the 2-month window has elapsed", async () => {
      // The window is anchored on the first commission and measured to the payment's Stripe
      // event time, which a test clock moves: the renewal two months on is just past it.
      await advanceClock(63);
      const maxSecond = await nthRenewal("Max's second renewal", maxSub.subscription, 1);
      const maxOutcome = await processed("invoice.paid", maxSecond.id);
      test.info().annotations.push({
        type: "window",
        description: `first commission ${String(await firstCommissionCreatedAt(db, maxSub.customer))}, second renewal event ${String(await providerCreatedAtForEvent(db, "stripe", "invoice.paid", maxSecond.id))}`,
      });
      expect(JSON.stringify(maxOutcome)).toContain("fixed_duration_elapsed");
      expect(await ledgerOf(maxSub.customer)).toHaveLength(2);

      await processed(
        "invoice.paid",
        (await nthRenewal("Fay's second renewal", faySub.subscription, 1)).id,
      );
      expect(await ledgerOf(faySub.customer), "first payment only: still one").toHaveLength(1);

      const fayTrialSecond = await nthRenewal(
        "the renewal after the trial's payment",
        fayTrial.subscription,
        1,
      );
      expect(JSON.stringify(await processed("invoice.paid", fayTrialSecond.id))).toContain(
        "first_payment_only",
      );
      expect(await ledgerOf(fayTrial.customer)).toHaveLength(1);

      expect(
        await renewals(halSub.subscription),
        "the cancelled subscription bills no more",
      ).toHaveLength(1);
      expect(await ledgerOf(halSub.customer)).toHaveLength(4);

      await processed(
        "invoice.paid",
        (await nthRenewal("the renewal after the upgrade", upSub.subscription, 1)).id,
      );
      expect((await ledgerOf(upSub.customer)).at(-1), "20% of the new $100.00 price").toBe(
        "earning 2000 pending",
      );
    });

    test("a dispute before approval reverses the commission, and winning it brings it back", async () => {
      const disputeCustomer = await stripe.one("customer", "POST", "/customers", {
        name: `${RUN} dispute customer`,
        email: `${RUN}-dispute@example.com`,
        "metadata[betterrewards_referral]": await trackClick(hal.code),
        payment_method: "pm_card_createDispute",
        "invoice_settings[default_payment_method]": "pm_card_createDispute",
      });
      created.customers.push(disputeCustomer.id);
      const disputed = await payInvoice(disputeCustomer.id, oneTime.id);
      await processed("invoice.paid", disputed.id);
      // The test card opens its dispute within seconds, so its reversal may already follow.
      expect((await ledgerOf(disputeCustomer.id))[0], "$20.00 on the $100.00 payment").toBe(
        "earning 2000 pending",
      );
      const dispute = await eventually(
        "the dispute",
        async () => {
          const [charge] = await stripe.list("charge", `/charges?customer=${disputeCustomer.id}`);
          const disputes = await stripe.list("dispute", "/disputes?limit=10");
          return disputes.find((item) => charge && idOf(item.charge) === charge.id) ?? null;
        },
        180_000,
      );
      await processed("charge.dispute.created", dispute.id);
      expect(await ledgerOf(disputeCustomer.id)).toEqual([
        "earning 2000 pending",
        "reversal -2000 pending",
      ]);
      // Test mode decides a dispute from its evidence: "winning_evidence" wins it.
      await stripe.call("POST", `/disputes/${dispute.id}`, {
        "evidence[uncategorized_text]": "winning_evidence",
        submit: "true",
      });
      await processed("charge.dispute.closed", dispute.id);
      expect(await ledgerOf(disputeCustomer.id), "won: the reversal is voided").toEqual([
        "earning 2000 pending",
        "reversal -2000 void dispute_won",
      ]);
    });

    test("a refund that fails gives the commission back", async () => {
      const refundFailCustomer = await stripe.one("customer", "POST", "/customers", {
        name: `${RUN} refund-fail customer`,
        email: `${RUN}-refund-fail@example.com`,
        "metadata[betterrewards_referral]": await trackClick(hal.code),
        payment_method: "pm_card_refundFail",
        "invoice_settings[default_payment_method]": "pm_card_refundFail",
      });
      created.customers.push(refundFailCustomer.id);
      const invoice = await payInvoice(refundFailCustomer.id, oneTime.id);
      await processed("invoice.paid", invoice.id);
      const [charge] = await stripe.list(
        "charge",
        `/charges?customer=${refundFailCustomer.id}&limit=1`,
      );
      if (!charge) throw new Error("the invoice has no charge");
      // The test card's refund succeeds first, then fails a little later.
      const failing = await stripe.one("refund", "POST", "/refunds", { charge: charge.id });
      await processed("charge.refunded", charge.id);
      expect(await ledgerOf(refundFailCustomer.id)).toEqual([
        "earning 2000 pending",
        "reversal -2000 pending",
      ]);
      await expect
        .poll(async () => (await stripe.one("refund", "GET", `/refunds/${failing.id}`)).status, {
          timeout: 180_000,
        })
        .toBe("failed");
      // Stripe sends more than one charge.refund.updated for the refund (the first ones are
      // skipped): wait for the one that reports it failed.
      await expect
        .poll(() => processedEventResults(db, "stripe", "charge.refund.updated", failing.id), {
          timeout: 180_000,
        })
        .toContain("restored");
      expect(await ledgerOf(refundFailCustomer.id), "failed: the reversal is voided").toEqual([
        "earning 2000 pending",
        "reversal -2000 void refund_failed",
      ]);
    });

    test("recording a replay fixture of the order lifecycle", () => {
      test.skip(!process.env.RECORD_FIXTURE, "no fixture recording configured");
      // Recorded before cleanup removes the Stripe objects its API reads need
      // (see apps/app/test/recorded).
      execFileSync("pnpm", ["exec", "tsx", "test/recorded/record.ts"], {
        cwd: fileURLToPath(new URL("../../apps/app", import.meta.url)),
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
          LIVE_DATABASE_URL: env.databaseUrl,
          TEST_DATABASE_URL: env.databaseUrl,
          OUT: process.env.RECORD_FIXTURE,
        },
      });
    });
  });

  test.afterAll(async () => {
    // Remove what this run made in Stripe; a failed run may not have recorded the coupon yet.
    for (const id of created.subscriptions)
      await quietly(stripe.call("DELETE", `/subscriptions/${id}`));
    for (const id of created.testClocks)
      await quietly(stripe.call("DELETE", `/test_helpers/test_clocks/${id}`));
    for (const id of created.customers) await quietly(stripe.call("DELETE", `/customers/${id}`));
    for (const id of created.promotionCodes) {
      await quietly(stripe.call("POST", `/promotion_codes/${id}`, { active: "false" }));
    }
    for (const id of await programCouponIdsByNamePrefix(db, RUN)) {
      if (!created.coupons.includes(id)) created.coupons.push(id);
    }
    for (const id of created.coupons) await quietly(stripe.call("DELETE", `/coupons/${id}`));
    for (const id of created.products) {
      await quietly(stripe.call("POST", `/products/${id}`, { active: "false" }));
    }
  });
});

/** A partner's approved commissions. */
async function approvedCount(db: Database, partnerId: string): Promise<number> {
  return db.$count(
    commissionEntries,
    and(eq(commissionEntries.partnerId, partnerId), eq(commissionEntries.state, "approved")),
  );
}
