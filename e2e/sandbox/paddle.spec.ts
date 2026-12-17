import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { expect, test } from "../fixtures";
import { settings } from "../../apps/app/src/server/db/schema/index";
import { signInWithMagicLink } from "../support/auth";
import {
  ledgerTextForCustomer,
  partnerIdByEmail,
  programIdByName,
  providerConfigValue,
  referralCodeForPartner,
  webProductExists,
} from "../support/db";
import { env } from "../support/env";
import type { Mailbox } from "../support/mail";
import { eventually } from "../support/poll";
import { addPartnerViaUI, createSimpleProgram, field } from "../support/ui";

// Paddle Billing sandbox end-to-end: create a product and price, connect Paddle from the setup
// page (validating the key, creating the notification destination through the API and importing
// the catalog), add a program and partner, click the partner link and prepare a checkout
// transaction carrying the click. The hosted checkout is an interactive harness (a buyer enters
// Paddle's test card in a headed browser) because this suite does not automate Paddle's
// checkout frame yet; after the payment the API full refund is created and its webhook (Paddle
// auto-approves sandbox refunds about every ten minutes) must void the pending commission.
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

test.describe.serial("paddle sandbox end-to-end money path", () => {
  test.skip(!API_KEY, "Set PADDLE_SANDBOX_API_KEY to run the Paddle sandbox suite");

  let db: Parameters<typeof webProductExists>[0];
  let mail: Mailbox;
  let owner: Page;
  let page: Page;
  let productId = "";
  let priceId = "";
  let endpointId = "";
  let programId = "";
  let partnerId = "";
  let partnerCode = "";
  let clickId = "";
  let customerId = "";
  let transactionId = "";
  let adjustmentId = "";

  test.beforeAll(async ({ browser, db: shared, mail: inbox }) => {
    db = shared;
    mail = inbox;
    owner = await (await browser.newContext()).newPage();
  });

  test.afterAll(async () => {
    if (endpointId) {
      await quietly(paddleApi("DELETE", `/notification-settings/${endpointId}`));
    }
    if (priceId) await quietly(paddleApi("PATCH", `/prices/${priceId}`, { status: "archived" }));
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

    const clickResponse = await fetch(`${env.appUrl}/api/track/click`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: SITE.replace(/\/$/, ""),
        "user-agent": "Mozilla/5.0",
      },
      body: JSON.stringify({ code: partnerCode, url: `${SITE}?via=${partnerCode}` }),
    });
    const click: unknown = await clickResponse.json();
    clickId = isRecord(click) && typeof click.clickId === "string" ? click.clickId : "";
    expect(clickId).toMatch(/^clk_/);

    const customer = dataOf(
      await paddleApi("POST", "/customers", {
        email: `paddle-buyer-${RUN}@example.com`,
        name: "Paddle Buyer",
      }),
    );
    customerId = String(customer.id);
    const transaction = dataOf(
      await paddleApi("POST", "/transactions", {
        items: [{ price_id: priceId, quantity: 1 }],
        customer_id: customerId,
        custom_data: { betterrewards_referral: clickId },
        collection_mode: "automatic",
      }),
    );
    transactionId = String(transaction.id);
    expect(transactionId).toMatch(/^txn_/);
  });

  test("the buyer pays in Paddle Checkout (interactive harness) and the webhook earns the commission", async () => {
    test.skip(
      !INTERACTIVE,
      "Hosted Paddle Checkout is an interactive harness: run with PADDLE_SANDBOX_INTERACTIVE=1 and a headed browser",
    );
    test.skip(!CLIENT_TOKEN, "Set PADDLE_SANDBOX_CLIENT_TOKEN to open Paddle.js Checkout");
    test.setTimeout(20 * 60_000);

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
    console.info(
      `[paddle-e2e] Complete the Paddle sandbox checkout in the browser: card 4242 4242 4242 4242, any future expiry, CVV 100, cardholder Paddle Buyer.`,
    );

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

  test("a full refund through the API voids the pending commission", async () => {
    test.skip(!INTERACTIVE, "Needs the interactive checkout payment first");
    test.setTimeout(20 * 60_000);

    const refund = dataOf(
      await paddleApi("POST", "/adjustments", {
        action: "refund",
        type: "full",
        transaction_id: transactionId,
        reason: "BetterRewards sandbox e2e refund",
      }),
    );
    adjustmentId = String(refund.id);
    expect(adjustmentId).toMatch(/^adj_/);

    const ledger = await eventually(
      "the sandbox refund approval webhook (Paddle auto-approves about every 10 minutes)",
      async () => {
        const lines = await ledgerTextForCustomer(db, `paddle:${customerId}`);
        return lines.some((line) => line.includes("void")) ? lines : null;
      },
      15 * 60_000,
    );
    expect(ledger).toEqual(["earning 250 void refund"]);
  });
});
