import { eq } from "drizzle-orm";
import type { Frame, Locator, Page } from "@playwright/test";
import { billingEvents } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import {
  ledgerTextForClick,
  partnerIdByEmail,
  programIdByName,
  referralCodeForPartner,
  type Database,
} from "../support/db";
import { env } from "../support/env";
import { clickCheckoutLink, openReferredMerchantPage } from "../support/merchant";
import { eventually } from "../support/poll";
import { seedFinishedSetup } from "../support/seed";
import { addPartnerViaUI, createSimpleProgram, field } from "../support/ui";

// The Dodo Payments live money path in test mode: save the test key on /admin/dodo (which
// validates it and creates the webhook endpoint at the public tunnel), create a program and
// partner, click the partner's link, pay through a real Dodo hosted checkout with the test card,
// wait for the real payment.succeeded webhook and the pending commission, then refund through the
// API and wait for refund.succeeded to void the pending commission. Serviced by
// e2e/sandbox/dodo.sh, which opens the Cloudflare quick tunnel.

const API_KEY = process.env.DODO_TEST_API_KEY ?? process.env.DODO_SANDBOX_API_KEY ?? "";
const DODO_BASE = "https://test.dodopayments.com";
const RUN = `br-e2e-${Date.now().toString(36)}`;
const SITE = "https://www.saas.example.com/";
const PARTNER = { name: "Dodo Partner", email: "dodo-partner@acme.example.com" };
const BUYER_EMAIL = `${RUN}@mailinator.com`;

function isRecordArray(value: unknown, key: string): Array<Record<string, unknown>> {
  const list: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, key) : null;
  return Array.isArray(list)
    ? list.filter(
        (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
      )
    : [];
}

async function dodoApi(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${DODO_BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${API_KEY}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const json: unknown = text ? JSON.parse(text) : null;
  return { status: response.status, json };
}

function jsonString(json: unknown, key: string): string | null {
  if (typeof json !== "object" || json === null) return null;
  const value: unknown = Reflect.get(json, key);
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function trackClick(code: string): Promise<string> {
  const response = await fetch(`${env.appUrl}/api/track/click`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
    body: JSON.stringify({ code, url: `${SITE}?via=${code}` }),
  });
  const body: unknown = await response.json();
  const clickId = jsonString(body, "clickId");
  if (!clickId?.startsWith("clk_")) throw new Error(`no click for ${code}`);
  return clickId;
}

async function cardInput(
  page: Page,
  selectors: string[],
): Promise<{ frame: Frame | Page; locator: Locator } | null> {
  for (const frame of page.frames()) {
    for (const selector of selectors) {
      const locator = frame.locator(selector).first();
      if ((await locator.count().catch(() => 0)) > 0) {
        return { frame, locator };
      }
    }
  }
  return null;
}

/**
 * Pays Dodo's hosted checkout with the test card. The session prefills (and locks) the email; the
 * card, name, country and postal code and the Pay Now button live in the card iframe.
 */
async function payHostedCheckout(page: Page, buyer = BUYER_EMAIL): Promise<void> {
  await expect(page).toHaveURL(/checkout\.dodopayments\.com/);
  // While the page loads it briefly holds a second, hidden copy of the form.
  const email = page.locator('input[name="email"]').filter({ visible: true });
  await email.first().waitFor({ timeout: 60_000 });
  let frame: Frame | Page | null = null;
  for (let waited = 0; !frame && waited < 60_000; waited += 500) {
    frame = (await cardInput(page, ['input[autocomplete="cc-number"]']))?.frame ?? null;
    if (frame) break;
    // Where Dodo offers several payment methods (in the US, for one), the card fields only show
    // once Card is chosen.
    for (const candidate of page.frames()) {
      const method = candidate.getByRole("radio", { name: "Card", exact: true });
      if (await method.isVisible().catch(() => false)) {
        await method.click({ timeout: 5_000 }).catch(() => undefined);
      }
    }
    await page.waitForTimeout(500);
  }
  if (!frame) {
    throw new Error("Dodo hosted checkout card fields not found (see e2e/sandbox/dodo.md)");
  }
  // (The cardholder name must be letters only: "E2E" in it keeps the form incomplete.)
  const card = frame;
  const pay = card.getByRole("button", { name: /^Pay Now$/i });
  // The card iframe can drop keystrokes while it initializes: type the details again until the
  // Pay Now button reports the form complete.
  await expect(async () => {
    // A payment link asks for the email; a session prefills and locks it.
    if ((await email.isEditable()) && !(await email.inputValue())) await email.fill(buyer);
    for (const [autocomplete, value] of [
      ["cc-number", "4242424242424242"],
      ["cc-exp", "0632"],
      ["cc-csc", "123"],
    ] as const) {
      const input = card.locator(`input[autocomplete="${autocomplete}"]`);
      await input.clear();
      await input.pressSequentially(value, { delay: 30 });
    }
    const name = card.locator('input[autocomplete="name"]');
    if ((await name.count()) > 0 && !(await name.inputValue())) await name.fill("Dodo Test Buyer");
    const country = card.locator('select[autocomplete="country"]');
    // A session with a billing address fills these and locks them.
    if ((await country.count()) > 0 && (await country.isEnabled())) {
      await country.selectOption("US");
    }
    const postal = card.locator('input[autocomplete="postal-code"]');
    if ((await postal.count()) > 0 && (await postal.isEditable())) await postal.fill("10001");
    await expect(pay).not.toHaveAttribute("aria-disabled", "true", { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await pay.click();
  await expect(page).toHaveURL(/\/status\/[^/]+\/succeeded|\/api\/health/, { timeout: 60_000 });
}

test.describe.serial("Dodo Payments end-to-end money path", () => {
  let db: Database;
  let productId = process.env.DODO_TEST_PRODUCT_ID?.trim() ?? "";
  let createdProduct = false;
  let clickId = "";
  let partnerId = "";

  test.beforeAll(async ({ browser, db: shared }) => {
    db = shared;
    if (!API_KEY.startsWith("dodo_test_")) throw new Error("DODO_TEST_API_KEY is required");
    if (!productId) {
      const created = await dodoApi("POST", "/products", {
        name: `${RUN} product`,
        tax_category: "digital_products",
        price: { type: "one_time_price", currency: "USD", price: 2000, discount_bps: 0 },
        metadata: { test_run: RUN },
      });
      expect(created.status, JSON.stringify(created.json)).toBe(200);
      productId = jsonString(created.json, "product_id") ?? "";
      if (!productId) throw new Error("no product_id from Dodo");
      createdProduct = true;
    }
    // Unused browser here; the tests open their own pages through the fixtures.
    void browser;
  });

  test.afterAll(async () => {
    // The webhook endpoint setup created points at this run's tunnel: remove it, or Dodo keeps
    // retrying a dead URL.
    const endpoints = await dodoApi("GET", "/webhooks").catch(() => null);
    const items = isRecordArray(endpoints?.json, "data");
    for (const item of items) {
      if (typeof item.id === "string" && String(item.url).startsWith(env.appUrl)) {
        await dodoApi("DELETE", `/webhooks/${encodeURIComponent(item.id)}`).catch(() => undefined);
      }
    }
    if (createdProduct && productId) {
      await dodoApi("DELETE", `/products/${encodeURIComponent(productId)}`).catch(() => undefined);
    }
  });

  test("connects through setup, pays a click, earns pending and reverses on refund", async ({
    browser,
    db: shared,
    ownerId,
    signedIn,
  }) => {
    db = shared;
    expect(ownerId).toBeTruthy();
    await seedFinishedSetup(db);
    const owner = await signedIn("owner@acme.example.com");
    await owner.goto("/admin/dodo");
    await field(owner, "Dodo Payments API key").fill(API_KEY);
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await expect(owner.getByText("Webhook signing secret configured")).toBeVisible({
      timeout: 30_000,
    });
    await expect(owner.getByText("betterrewards created and manages this endpoint.")).toBeVisible();
    expect(await db.select().from(billingEvents).where(eq(billingEvents.provider, "dodo"))).toEqual(
      [],
    );

    await createSimpleProgram(owner, {
      name: `${RUN} program`,
      destinationUrl: SITE,
      percent: 20,
      holdDays: 7,
    });
    const programId = await eventually("the program", () => programIdByName(db, `${RUN} program`));
    if (!programId) throw new Error("the program was not created");
    await addPartnerViaUI(owner, { ...PARTNER, programId });
    const foundPartnerId = await eventually("the partner", () =>
      partnerIdByEmail(db, PARTNER.email, programId),
    );
    if (!foundPartnerId) throw new Error("the partner was not created");
    partnerId = foundPartnerId;
    const partner = await signedIn(PARTNER.email);
    await partner.goto("/portal");
    const code = await referralCodeForPartner(db, partnerId);
    if (!code) throw new Error("the partner has no referral code");
    clickId = await trackClick(code);

    const session = await dodoApi("POST", "/checkouts", {
      product_cart: [{ product_id: productId, quantity: 1 }],
      customer: { email: BUYER_EMAIL, name: "Dodo Test Buyer" },
      // Dodo picks the payment methods by country: the same ones on every machine.
      billing_address: { country: "US", zipcode: "10001" },
      metadata: { betterrewards_referral: clickId },
      return_url: `${env.appUrl}/api/health`,
    });
    expect(session.status, JSON.stringify(session.json)).toBe(200);
    const checkoutUrl = jsonString(session.json, "checkout_url");
    if (!checkoutUrl) throw new Error("no checkout_url from Dodo");

    const buyer = await owner.context().browser()?.newContext();
    if (!buyer) throw new Error("no browser context");
    const page = await buyer.newPage();
    await page.goto(checkoutUrl);
    await payHostedCheckout(page);

    await eventually(
      "the paid commission",
      async () => {
        const rows = await ledgerTextForClick(db, clickId);
        return rows.some((row) => row.startsWith("earning ")) ? rows : null;
      },
      180_000,
    );
    const earned = await ledgerTextForClick(db, clickId);
    expect(earned).toContain("earning 400 pending");

    // Refund through the API; Dodo sends refund.succeeded to the tunnel endpoint.
    const [paymentEvent] = await db
      .select({ transactionId: billingEvents.transactionId })
      .from(billingEvents)
      .where(eq(billingEvents.eventType, "payment.succeeded"));
    const paymentId = paymentEvent?.transactionId ?? "";
    if (!paymentId) throw new Error("no processed payment.succeeded event");
    const refund = await dodoApi("POST", "/refunds", {
      payment_id: paymentId,
      reason: "betterrewards e2e refund",
    });
    expect(refund.status, JSON.stringify(refund.json)).toBe(200);

    await eventually(
      "the refunded commission",
      async () => {
        const rows = await ledgerTextForClick(db, clickId);
        return rows.some((row) => row.includes(" void refund")) ? rows : null;
      },
      180_000,
    );
    expect(await ledgerTextForClick(db, clickId)).toContain("earning 400 void refund");

    // A referred visitor buys through the product's payment link, which the snippet tags.
    const visitorContext = await browser.newContext();
    const visitor = await visitorContext.newPage();
    const linkClick = await openReferredMerchantPage(
      visitor,
      code,
      `<a href="https://test.checkout.dodopayments.com/buy/${productId}?quantity=1">Buy with Dodo</a>`,
    );
    const opened = await clickCheckoutLink(
      visitor,
      "Buy with Dodo",
      (url) => url.pathname === `/buy/${productId}`,
    );
    expect(opened.searchParams.get("metadata_betterrewards_referral")).toBe(linkClick);
    // Another buyer: a customer who already has a referral keeps it.
    await payHostedCheckout(visitor, `${RUN}-visitor@mailinator.com`);
    const linkLedger = await eventually(
      "payment.succeeded for the payment link and its commission",
      async () => {
        const rows = await ledgerTextForClick(db, linkClick);
        return rows.length > 0 ? rows : null;
      },
      180_000,
    );
    expect(linkLedger).toEqual(["earning 400 pending"]);
    await visitorContext.close();
    await buyer.close();
  });
});
