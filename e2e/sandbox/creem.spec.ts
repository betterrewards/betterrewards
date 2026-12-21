import type { Frame, Locator, Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { commissionEntries, referrals } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { ledgerTextForClick, referralCodeForPartner, webProductExists } from "../support/db";
import { env } from "../support/env";
import { clickCheckoutLink, openReferredMerchantPage } from "../support/merchant";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";

// The Creem money path against a real test-mode account through a public tunnel: the owner
// connects through /admin/creem (key validation, webhook endpoint creation through the API,
// catalog import), a referred hosted-checkout purchase earns a pending commission, and a refund
// through the API reverses it. Run by e2e/sandbox/creem.sh.

const API_KEY = process.env.CREEM_SANDBOX_API_KEY?.trim() ?? "";
const API_BASE = "https://test-api.creem.io/v1";
const RUN = `br-e2e-${Date.now().toString(36)}`;
const SITE = "https://www.saas.example.com/";
const PARTNER = { name: "Pat Partner", email: "pat@example.com" };

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function creemApi(method: string, path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      "x-api-key": API_KEY,
      accept: "application/json",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`Creem ${method} ${path}: ${response.status} ${raw.slice(0, 500)}`);
  }
  try {
    return raw.length > 0 ? JSON.parse(raw) : null;
  } catch {
    throw new Error(`Creem ${method} ${path}: ${response.status} non-JSON ${raw.slice(0, 500)}`);
  }
}

async function trackClick(code: string): Promise<string> {
  const response = await fetch(`${env.appUrl}/api/track/click`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE },
    body: JSON.stringify({ code, url: `${SITE}?via=${code}` }),
  });
  const body = asRecord(await response.json());
  const clickId = text(body.clickId);
  if (!clickId.startsWith("clk_")) throw new Error(`no click for ${code}`);
  return clickId;
}

/** The frame (the page or an iframe) holding `selector`, waiting up to a minute for it. */
async function frameWith(page: Page, selector: string): Promise<Frame> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (
        (await frame
          .locator(selector)
          .count()
          .catch(() => 0)) > 0
      )
        return frame;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(
    `Creem hosted checkout: no ${selector}; rerun with CREEM_INTERACTIVE=1 to complete it by hand`,
  );
}

async function chooseOption(page: Page, box: Locator, option: string): Promise<void> {
  await box.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Pays the hosted checkout open in `page` (after opening `checkoutUrl`, when given). */
async function payOnHostedCheckout(
  page: Page,
  checkoutUrl: string | null,
  buyer = `${RUN}@mailinator.com`,
): Promise<void> {
  if (checkoutUrl) await page.goto(checkoutUrl);
  if (process.env.CREEM_INTERACTIVE === "1") {
    console.info(`[creem-e2e] Complete the hosted checkout at ${page.url()}`);
    return;
  }
  // Step 1: contact details, then "Continue to payment".
  await page.getByLabel("Email", { exact: true }).fill(buyer);
  await page.getByLabel("Full name", { exact: true }).fill("Test Buyer");
  // Creem picks the country from the browser's address, and a US one also asks for the street,
  // state, city and postal code: always choose it, so every machine fills the same form.
  await chooseOption(page, page.getByRole("combobox").first(), "United States");
  await page.getByPlaceholder("Address line 1", { exact: true }).fill("1 Main St");
  await page.getByPlaceholder("City", { exact: true }).fill("New York");
  await page.getByPlaceholder("Postal Code", { exact: true }).fill("10001");
  await chooseOption(page, page.getByRole("combobox").filter({ hasText: /^State$/ }), "New York");
  await page.getByRole("button", { name: "Continue to payment" }).click();
  // Step 2: the card fields live in the card processor's iframe; Creem's successful test card.
  const frame = await frameWith(page, 'input[autocomplete="cc-number"]');
  await frame.locator('input[autocomplete="cc-number"]').pressSequentially("4111111111111111");
  await frame.locator('input[autocomplete="cc-exp"]').pressSequentially("1234");
  await frame.locator('input[autocomplete="cc-csc"]').pressSequentially("123");
  await page.locator('input[autocomplete="cc-name"]').fill("Test Buyer");
  // The card form tokenizes asynchronously: a click right after typing can be ignored, so click
  // again until the checkout moves to its return page.
  await expect(async () => {
    if (!/\/return/.test(page.url())) {
      await page.getByRole("button", { name: /^Pay \$/ }).click({ timeout: 5_000 });
    }
    await expect(page).toHaveURL(/\/return/, { timeout: 15_000 });
  }).toPass({ timeout: 90_000 });
}

test("Creem: setup, hosted checkout, commission and API refund", async ({
  browser,
  db,
  ownerId,
  signedIn,
}) => {
  test.skip(!API_KEY, "CREEM_SANDBOX_API_KEY is not set");
  test.setTimeout(10 * 60_000);
  let productId = "";
  let endpointId = "";

  try {
    const createdProduct = asRecord(
      await creemApi("POST", "/products", {
        name: `${RUN} One-time`,
        description: "betterrewards end-to-end test product",
        price: 1000,
        currency: "USD",
        // Creem rejects billing_period on a one-time product ("once" now reads as recurring).
        billing_type: "onetime",
        tax_mode: "exclusive",
        external_id: RUN,
      }),
    );
    productId = text(createdProduct.id);
    if (!productId) throw new Error("Creem created no product id");

    await seedFinishedSetup(db);
    const owner = await signedIn(env.ownerEmail);

    // The setup page validates the key, creates the endpoint through the API and imports the catalog.
    await owner.goto("/admin/creem");
    await owner.getByLabel(/Creem API key/).fill(API_KEY);
    await owner.getByLabel("Environment").selectOption("sandbox");
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => webProductExists(db, productId), { timeout: 60_000 }).toBe(true);

    const endpointUrl = `${env.appUrl}/api/webhooks/billing/creem`;
    const listed = asRecord(await creemApi("GET", "/webhooks"));
    const items = Array.isArray(listed.items) ? listed.items : [];
    const endpoint = items
      .map((item) => asRecord(item))
      .find((item) => text(item.url) === endpointUrl);
    endpointId = text(endpoint?.id);
    expect(endpointId, "setup created a webhook endpoint for the tunnel URL").toBeTruthy();

    const program = await seedProgram(db, ownerId, {
      name: `${RUN} program`,
      holdDays: 30,
      webProductIds: [],
    });
    const partnerId = await seedPartner(db, {
      programId: program.id,
      ownerId,
      ...PARTNER,
    });
    const code = await referralCodeForPartner(db, partnerId);
    if (!code) throw new Error("the approved partner has no referral code");
    const clickId = await trackClick(code);

    const checkout = asRecord(
      await creemApi("POST", "/checkouts", {
        product_id: productId,
        success_url: `${env.appUrl}/admin/creem?creem_e2e=done`,
        request_id: RUN,
        metadata: { betterrewards_referral: clickId },
      }),
    );
    const checkoutUrl = text(checkout.checkout_url);
    if (!checkoutUrl) throw new Error("Creem returned no checkout_url");

    await payOnHostedCheckout(owner, checkoutUrl);
    await expect
      .poll(async () => (await ledgerTextForClick(db, clickId)).length, { timeout: 180_000 })
      .toBe(1);
    const lines = await ledgerTextForClick(db, clickId);
    expect(lines[0]).toMatch(/^earning [1-9]\d* pending$/);
    const commission = Number((lines[0] ?? "").split(" ")[1]);

    const [entry] = await db
      .select({ paymentKey: commissionEntries.paymentKey })
      .from(commissionEntries)
      .innerJoin(referrals, eq(referrals.id, commissionEntries.referralId))
      .where(eq(referrals.clickId, clickId));
    const transactionId = (entry?.paymentKey ?? "").replace(/^creem:/, "");
    expect(transactionId).toMatch(/^tran_/);

    const refunded = asRecord(
      await creemApi("POST", "/refunds", { transaction_id: transactionId }),
    );
    expect(["pending", "succeeded"]).toContain(text(refunded.status));

    await expect
      .poll(async () => await ledgerTextForClick(db, clickId), {
        timeout: 120_000,
      })
      // A refund during the hold voids the pending commission in place.
      .toEqual([`earning ${commission} void refund`]);

    // A referred visitor buys through the product's payment link, which the snippet tags.
    const visitorContext = await browser.newContext();
    const visitor = await visitorContext.newPage();
    const linkClick = await openReferredMerchantPage(
      visitor,
      code,
      `<a href="https://creem.io/test/product/${productId}">Buy with Creem</a>`,
    );
    const opened = await clickCheckoutLink(visitor, "Buy with Creem", (url) =>
      url.pathname.endsWith(`/product/${productId}`),
    );
    expect(opened.searchParams.get("metadata[betterrewards_referral]")).toBe(linkClick);
    // Another buyer: a customer who already has a referral keeps it.
    await payOnHostedCheckout(visitor, null, `${RUN}-visitor@mailinator.com`);
    await expect
      .poll(async () => await ledgerTextForClick(db, linkClick), { timeout: 180_000 })
      .toEqual([`earning ${commission} pending`]);
    await visitorContext.close();
  } finally {
    // Soft checks: what a run leaves behind in the account is reported, without hiding the
    // failure that ended the test.
    if (endpointId) {
      const left = await creemApi("DELETE", `/webhooks/${endpointId}`).then(() => "", String);
      expect.soft(left, "the webhook endpoint is deleted").toBe("");
    }
    if (productId) {
      const status = await creemApi("PATCH", `/products/${productId}`, {
        status: "archived",
      }).then((product) => text(asRecord(product).status), String);
      expect.soft(status, "the test product is archived").toBe("archived");
    }
  }
});
