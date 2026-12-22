import type { Frame, Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { expect, test } from "../fixtures";
import { settings } from "../../apps/app/src/server/db/schema/index";
import { signInWithMagicLink } from "../support/auth";
import {
  ledgerTextForClick,
  ledgerTextForCustomer,
  partnerIdByEmail,
  programIdByName,
  providerConfigValue,
  referralCodeForPartner,
  webProductExists,
} from "../support/db";
import { env } from "../support/env";
import type { Mailbox } from "../support/mail";
import { openReferredMerchantPage } from "../support/merchant";
import { eventually } from "../support/poll";
import { addPartnerViaUI, createSimpleProgram, field } from "../support/ui";

// Paddle Billing sandbox end-to-end: create a product and price, connect Paddle from the setup
// page (validating the key, creating the notification destination through the API and importing
// the catalog), add a program and partner, click the partner link and prepare a checkout
// transaction carrying the click. The suite pays it in Paddle's checkout frame with the test card
// (PADDLE_SANDBOX_INTERACTIVE=1 leaves the card to a person in a headed browser), buys again
// through a paddle_button the snippet tagged and pays a one-time price, then refunds the
// subscription's payment and the one-time payment in full through the API; the webhooks (Paddle
// auto-approves sandbox refunds about every ten minutes) must void both pending commissions.
//
// One real lifecycle, in order (test.describe.serial): later steps use the objects earlier steps
// made in the sandbox account. Everything named br-e2e-<run> is cleaned up at the end.

const API_KEY = process.env.PADDLE_SANDBOX_API_KEY?.trim() ?? "";
const CLIENT_TOKEN = process.env.PADDLE_SANDBOX_CLIENT_TOKEN?.trim() ?? "";
const INTERACTIVE = process.env.PADDLE_SANDBOX_INTERACTIVE === "1";
const RUN = `br-e2e-${Date.now().toString(36)}`;
const SITE = "https://www.saas.example.com/";

type ApiRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ApiRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function paddleApi(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<ApiRecord> {
  const response = await fetch(`https://sandbox-api.paddle.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${API_KEY}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Paddle ${method} ${path} failed: ${response.status} ${text}`);
  }
  const parsed: unknown = text ? JSON.parse(text) : null;
  if (!isRecord(parsed)) throw new Error("Paddle response is not an object");
  return parsed;
}

const dataOf = (value: ApiRecord): ApiRecord => {
  if (!isRecord(value.data)) throw new Error("Paddle response has no data");
  return value.data;
};

const quietly = (call: Promise<unknown>) => call.catch(() => undefined);

/** A new customer's transaction for a price, carrying a click. */
async function createTransaction(price: string, email: string, click: string) {
  const customer = dataOf(await paddleApi("POST", "/customers", { email, name: "Paddle Buyer" }));
  const transaction = dataOf(
    await paddleApi("POST", "/transactions", {
      items: [{ price_id: price, quantity: 1 }],
      customer_id: customer.id,
      custom_data: { betterrewards_referral: click },
      collection_mode: "automatic",
    }),
  );
  expect(String(transaction.id)).toMatch(/^txn_/);
  return { customerId: String(customer.id), transactionId: String(transaction.id) };
}

/** Paddle's checkout frame once Paddle.js opened the overlay and showed one of its forms. */
async function paddleCheckoutFrame(page: Page): Promise<Frame> {
  for (let waited = 0; waited < 60_000; waited += 500) {
    const frame = page
      .frames()
      .find((candidate) => /buy\.paddle\.com\/checkout/.test(candidate.url()));
    if (frame) {
      const forms = frame
        .getByTestId("cardNumberInput")
        .or(frame.getByTestId("combinedAuthenticationLocationFormSubmitButton"));
      if ((await forms.count()) > 0) return frame;
    }
    await page.waitForTimeout(500);
  }
  throw new Error("Paddle's checkout frame did not open");
}

/** Opens Paddle.js's overlay for a transaction. */
async function openPaddleOverlay(page: Page, transactionId: string): Promise<void> {
  await page.goto(`${env.appUrl}/api/health`);
  const token = JSON.stringify(CLIENT_TOKEN);
  const transaction = JSON.stringify(transactionId);
  const successUrl = JSON.stringify(`${env.appUrl}/api/health`);
  await page.setContent(
    `<!doctype html><html><body>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>
window.addEventListener("load", function () {
  Paddle.Environment.set("sandbox");
  Paddle.Initialize({
    token: ${token},
    checkout: { settings: { displayMode: "overlay", variant: "one-page", successUrl: ${successUrl} } }
  });
  Paddle.Checkout.open({ transactionId: ${transaction} });
});
</script>
</body></html>`,
    { waitUntil: "load" },
  );
}

/** Pays the open Paddle overlay with the sandbox test card (CVV 100). */
async function payPaddleOverlay(page: Page, email: string): Promise<void> {
  const checkout = await paddleCheckoutFrame(page);
  // Without a customer on the transaction (a paddle_button), Paddle first asks for the buyer's
  // email, country and postcode, then shows the card form.
  const details = checkout.getByTestId("combinedAuthenticationLocationFormSubmitButton");
  if (await details.isVisible().catch(() => false)) {
    await checkout.getByTestId("authenticationEmailInput").fill(email);
    await checkout.getByTestId("countriesSelect").selectOption("US");
    await checkout.getByTestId("postcodeInput").fill("10001");
    await details.click();
  }
  await expect(checkout.getByTestId("cardNumberInput")).toBeVisible({ timeout: 30_000 });
  const emailInput = checkout.getByTestId("authenticationEmailInput");
  if ((await emailInput.isVisible().catch(() => false)) && !(await emailInput.inputValue())) {
    await emailInput.fill(email);
  }
  await checkout.getByTestId("cardholderNameInput").fill("Paddle Buyer");
  await checkout.getByTestId("cardNumberInput").pressSequentially("4242424242424242");
  await checkout.getByTestId("expiryDateField").pressSequentially("1234");
  await checkout.getByTestId("cardVerificationValueInput").pressSequentially("100");
  const country = checkout.getByTestId("countriesSelect");
  if ((await country.count()) > 0) await country.selectOption("US");
  const postcode = checkout.getByTestId("postcodeInput");
  if ((await postcode.isVisible().catch(() => false)) && !(await postcode.inputValue())) {
    await postcode.fill("10001");
  }
  // Changing the country or postcode recalculates tax, and Paddle then asks for a second click
  // ("Tax calculated! Click 'Subscribe now' to try again."): click until the form is gone.
  const submit = checkout.getByTestId("cardPaymentFormSubmitButton");
  await expect(async () => {
    if (await submit.isVisible().catch(() => false)) await submit.click({ timeout: 5_000 });
    await expect(submit).toBeHidden({ timeout: 15_000 });
  }).toPass({ timeout: 90_000 });
}

test.describe.serial("paddle sandbox end-to-end money path", () => {
  test.skip(!API_KEY, "Set PADDLE_SANDBOX_API_KEY to run the Paddle sandbox suite");

  let db: Parameters<typeof webProductExists>[0];
  let mail: Mailbox;
  let owner: Page;
  let page: Page;
  let productId = "";
  let priceId = "";
  let oneTimePriceId = "";
  let endpointId = "";
  let programId = "";
  let partnerId = "";
  let partnerCode = "";
  let customerId = "";
  let transactionId = "";
  let oneTimeCustomerId = "";
  let oneTimeTransactionId = "";

  /** A click on the partner's link. */
  async function trackClick(): Promise<string> {
    const response = await fetch(`${env.appUrl}/api/track/click`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: SITE.replace(/\/$/, ""),
        "user-agent": "Mozilla/5.0",
      },
      body: JSON.stringify({ code: partnerCode, url: `${SITE}?via=${partnerCode}` }),
    });
    const click: unknown = await response.json();
    const id = isRecord(click) && typeof click.clickId === "string" ? click.clickId : "";
    expect(id).toMatch(/^clk_/);
    return id;
  }

  test.beforeAll(async ({ browser, db: shared, mail: inbox }) => {
    db = shared;
    mail = inbox;
    owner = await (await browser.newContext()).newPage();
  });

  test.afterAll(async () => {
    if (endpointId) {
      await quietly(paddleApi("DELETE", `/notification-settings/${endpointId}`));
    }
    for (const id of [priceId, oneTimePriceId]) {
      if (id) await quietly(paddleApi("PATCH", `/prices/${id}`, { status: "archived" }));
    }
    if (productId) {
      await quietly(paddleApi("PATCH", `/products/${productId}`, { status: "archived" }));
    }
  });

  test("setup creates the product catalog, webhook endpoint and imports products", async () => {
    const product = dataOf(
      await paddleApi("POST", "/products", {
        name: `${RUN} Product`,
        tax_category: "standard",
        description: `${RUN} sandbox product`,
        custom_data: { source: "betterrewards-e2e" },
      }),
    );
    productId = String(product.id);
    const price = dataOf(
      await paddleApi("POST", "/prices", {
        product_id: productId,
        description: `${RUN} Monthly`,
        name: "Monthly",
        unit_price: { amount: "1000", currency_code: "USD" },
        billing_cycle: { interval: "month", frequency: 1 },
        quantity: { minimum: 1, maximum: 100 },
      }),
    );
    priceId = String(price.id);
    // Without a billing_cycle the price is charged once.
    const oneTimePrice = dataOf(
      await paddleApi("POST", "/prices", {
        product_id: productId,
        description: `${RUN} One-time`,
        name: "One-time",
        unit_price: { amount: "2000", currency_code: "USD" },
        quantity: { minimum: 1, maximum: 100 },
      }),
    );
    oneTimePriceId = String(oneTimePrice.id);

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

    await owner.goto("/admin/paddle");
    await field(owner, "Paddle API key").fill(API_KEY);
    await owner.getByRole("button", { name: "Save", exact: true }).click();

    endpointId = await eventually(
      "the Paddle webhook endpoint saved",
      async () => (await providerConfigValue(db, "paddle", "webhookEndpointId")) ?? null,
      120_000,
    );
    await expect.poll(() => webProductExists(db, productId), { timeout: 120_000 }).toBe(true);
    const setting = dataOf(await paddleApi("GET", `/notification-settings/${endpointId}`));
    expect(setting.destination).toBe(`${env.appUrl}/api/webhooks/billing/paddle`);
    const events = Array.isArray(setting.subscribed_events)
      ? setting.subscribed_events.flatMap((event) => {
          if (typeof event === "string") return [event];
          if (isRecord(event) && typeof event.name === "string") return [event.name];
          return [];
        })
      : [];
    expect(events).toEqual(
      expect.arrayContaining([
        "transaction.completed",
        "adjustment.created",
        "adjustment.updated",
        "subscription.updated",
        "subscription.canceled",
      ]),
    );
  });

  test("a program, partner, click and a Paddle checkout transaction carry the click", async ({
    page: browserPage,
  }) => {
    page = browserPage;
    await createSimpleProgram(owner, {
      name: `${RUN} Pro`,
      destinationUrl: SITE,
      percent: 25,
      paysOn: "lifetime",
      holdDays: 30,
    });
    programId = await eventually("the program", () => programIdByName(db, `${RUN} Pro`));
    const email = `paddle-${RUN}@example.com`;
    await addPartnerViaUI(owner, { name: "Paddle Partner", email, programId });
    partnerId = await eventually("the partner", () => partnerIdByEmail(db, email, programId));
    partnerCode = (await referralCodeForPartner(db, partnerId)) ?? "";
    if (!partnerCode) throw new Error("the partner has no referral code");

    ({ customerId, transactionId } = await createTransaction(
      priceId,
      `paddle-buyer-${RUN}@mailinator.com`,
      await trackClick(),
    ));
  });

  test("the buyer pays in Paddle Checkout and the webhook earns the commission", async ({
    page: checkoutPage,
  }) => {
    page = checkoutPage;
    test.skip(!CLIENT_TOKEN, "Set PADDLE_SANDBOX_CLIENT_TOKEN to open Paddle.js Checkout");
    test.setTimeout(20 * 60_000);

    await openPaddleOverlay(page, transactionId);
    if (INTERACTIVE) {
      console.info(
        `[paddle-e2e] Complete the Paddle sandbox checkout in the browser: card 4242 4242 4242 4242, any future expiry, CVV 100, cardholder Paddle Buyer.`,
      );
    } else {
      await payPaddleOverlay(page, `paddle-buyer-${RUN}@mailinator.com`);
    }

    const ledger = await eventually(
      "the Paddle checkout webhook and commission",
      async () => {
        const lines = await ledgerTextForCustomer(db, `paddle:${customerId}`);
        return lines.length > 0 ? lines : null;
      },
      15 * 60_000,
    );
    expect(ledger).toEqual(["earning 250 pending"]);
  });

  test("a referred visitor buys through a paddle_button the snippet tagged", async ({
    browser,
  }) => {
    test.skip(!CLIENT_TOKEN, "Set PADDLE_SANDBOX_CLIENT_TOKEN to open Paddle.js Checkout");
    test.skip(INTERACTIVE, "The interactive harness pays by hand once");
    test.setTimeout(10 * 60_000);
    const visitor = await (await browser.newContext()).newPage();
    const items = JSON.stringify([{ priceId, quantity: 1 }]).replaceAll('"', "&quot;");
    const linkClick = await openReferredMerchantPage(
      visitor,
      partnerCode,
      `<a href="#" class="paddle_button" data-items="${items}" data-custom-data="{&quot;plan&quot;:&quot;pro&quot;}">Buy with Paddle</a>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>Paddle.Environment.set("sandbox"); Paddle.Initialize({ token: ${JSON.stringify(CLIENT_TOKEN)} });</script>`,
    );
    const button = visitor.getByRole("link", { name: "Buy with Paddle" });
    await button.click();
    // The snippet merged the click into the button's custom data before Paddle.js read it.
    const customData: unknown = JSON.parse(
      (await button.getAttribute("data-custom-data")) ?? "null",
    );
    expect(customData).toEqual({ plan: "pro", betterrewards_referral: linkClick });
    await payPaddleOverlay(visitor, `paddle-visitor-${RUN}@mailinator.com`);
    const ledger = await eventually(
      "transaction.completed for the paddle_button purchase and its commission",
      async () => {
        const lines = await ledgerTextForClick(db, linkClick);
        return lines.length > 0 ? lines : null;
      },
      5 * 60_000,
    );
    expect(ledger).toEqual(["earning 250 pending"]);
    await visitor.context().close();
  });

  test("a one-time price earns the same way", async ({ page: checkoutPage }) => {
    test.skip(!CLIENT_TOKEN, "Set PADDLE_SANDBOX_CLIENT_TOKEN to open Paddle.js Checkout");
    test.skip(INTERACTIVE, "The interactive harness pays by hand once");
    test.setTimeout(10 * 60_000);
    const email = `paddle-onetime-${RUN}@mailinator.com`;
    ({ customerId: oneTimeCustomerId, transactionId: oneTimeTransactionId } =
      await createTransaction(oneTimePriceId, email, await trackClick()));
    await openPaddleOverlay(checkoutPage, oneTimeTransactionId);
    await payPaddleOverlay(checkoutPage, email);
    const ledger = await eventually(
      "transaction.completed for the one-time purchase and its commission",
      async () => {
        const lines = await ledgerTextForCustomer(db, `paddle:${oneTimeCustomerId}`);
        return lines.length > 0 ? lines : null;
      },
      5 * 60_000,
    );
    expect(ledger, "25% of $20.00").toEqual(["earning 500 pending"]);
    const paid = dataOf(await paddleApi("GET", `/transactions/${oneTimeTransactionId}`));
    expect(paid.subscription_id, "a one-time purchase starts no subscription").toBeNull();
  });

  test("full refunds through the API void the pending commissions", async () => {
    test.skip(!CLIENT_TOKEN, "Needs the checkout payment first");
    test.setTimeout(20 * 60_000);

    const refunded = [{ transaction: transactionId, customer: customerId, earned: 250 }];
    if (oneTimeTransactionId) {
      refunded.push({
        transaction: oneTimeTransactionId,
        customer: oneTimeCustomerId,
        earned: 500,
      });
    }
    // Both first: Paddle approves whatever is waiting in one go.
    for (const { transaction } of refunded) {
      const refund = dataOf(
        await paddleApi("POST", "/adjustments", {
          action: "refund",
          type: "full",
          transaction_id: transaction,
          reason: "BetterRewards sandbox e2e refund",
        }),
      );
      expect(String(refund.id)).toMatch(/^adj_/);
    }
    for (const { customer, earned } of refunded) {
      const ledger = await eventually(
        "the sandbox refund approval webhook (Paddle auto-approves about every 10 minutes)",
        async () => {
          const lines = await ledgerTextForCustomer(db, `paddle:${customer}`);
          return lines.some((line) => line.includes("void")) ? lines : null;
        },
        15 * 60_000,
      );
      expect(ledger).toEqual([`earning ${earned} void refund`]);
    }
  });
});
