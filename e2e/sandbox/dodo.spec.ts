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
import { eventually } from "../support/poll";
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
const BUYER_EMAIL = `${RUN}@example.com`;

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

/** Fills Dodo's hosted checkout with the documented test card and submits it. */
async function payHostedCheckout(page: Page): Promise<void> {
  await expect(page).toHaveURL(/checkout\.dodopayments\.com|dodopayments\.com/);
  const email = page.locator('input[type="email"], input[name="email"]').first();
  if ((await email.count()) > 0 && (await email.isVisible().catch(() => false))) {
    await email.fill(BUYER_EMAIL);
  } else {
    const emailFrame = await cardInput(page, ['input[type="email"]', 'input[name="email"]']);
    if (emailFrame) await emailFrame.locator.fill(BUYER_EMAIL);
  }
  const fields: Array<{ selectors: string[]; value: string }> = [
    {
      selectors: [
        'input[name="cardnumber"]',
        'input[autocomplete="cc-number"]',
        'input[placeholder*="Card number" i]',
        'input[placeholder*="card number" i]',
      ],
      value: "4242424242424242",
    },
    {
      selectors: [
        'input[name="exp-date"]',
        'input[autocomplete="cc-exp"]',
        'input[placeholder*="MM" i]',
        'input[placeholder*="Expiry" i]',
      ],
      value: "06/32",
    },
    {
      selectors: [
        'input[name="cvc"]',
        'input[autocomplete="cc-csc"]',
        'input[placeholder*="CVC" i]',
        'input[placeholder*="CVV" i]',
      ],
      value: "123",
    },
  ];
  for (const item of fields) {
    const found = await cardInput(page, item.selectors);
    if (!found) {
      throw new Error(
        "Dodo hosted checkout card fields not found (checkout UI may have changed; see e2e/sandbox/dodo.md)",
      );
    }
    await found.locator.fill(item.value);
  }
  const pay = page
    .getByRole("button", { name: /pay|subscribe|complete|continue/i })
    .or(page.locator('button[type="submit"]'))
    .first();
  await pay.click();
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
    if (createdProduct && productId) {
      await dodoApi("DELETE", `/products/${encodeURIComponent(productId)}`).catch(() => undefined);
    }
  });

  test("connects through setup, pays a click, earns pending and reverses on refund", async ({
    db: shared,
    signedIn,
  }) => {
    db = shared;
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
      customer: { email: BUYER_EMAIL, name: "Dodo E2E Buyer" },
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
    await buyer.close();
  });
});
