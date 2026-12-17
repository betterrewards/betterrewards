import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { commissionEntries, referrals } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { ledgerTextForClick, referralCodeForPartner, webProductExists } from "../support/db";
import { env } from "../support/env";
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
  const parsed: unknown = raw.length > 0 ? JSON.parse(raw) : null;
  if (!response.ok) {
    throw new Error(`Creem ${method} ${path}: ${response.status} ${raw}`);
  }
  return parsed;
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

async function payOnHostedCheckout(page: Page, checkoutUrl: string): Promise<void> {
  await page.goto(checkoutUrl);
  if (process.env.CREEM_INTERACTIVE === "1") {
    console.info(`[creem-e2e] Complete the hosted checkout at ${checkoutUrl}`);
    return;
  }
  const email = page.getByLabel(/email/i).first();
  if ((await email.count()) > 0) await email.fill(`${RUN}@example.com`);
  const card = page
    .locator(
      'input[autocomplete="cc-number"], input[name="cardNumber"], input[name="card_number"], input[placeholder*="card number" i]',
    )
    .first();
  const hasCard = await card.waitFor({ state: "visible", timeout: 20_000 }).then(
    () => true,
    () => false,
  );
  if (!hasCard) {
    throw new Error(
      "Creem hosted checkout card form was not recognised; rerun with CREEM_INTERACTIVE=1 to complete it by hand",
    );
  }
  await card.fill("4111111111111111");
  const expiry = page
    .locator('input[autocomplete="cc-exp"], input[name*="exp" i], input[placeholder*="/" i]')
    .first();
  if ((await expiry.count()) > 0) await expiry.fill("12/34");
  const cvc = page
    .locator('input[autocomplete="cc-csc"], input[name*="cvc" i], input[name*="cvv" i]')
    .first();
  if ((await cvc.count()) > 0) await cvc.fill("123");
  const name = page.locator('input[autocomplete="cc-name"], input[name*="name" i]').first();
  if ((await name.count()) > 0) await name.fill("Test Buyer");
  const pay = page.getByRole("button", { name: /pay|complete|purchase|subscribe/i }).last();
  await pay.click();
}

test("Creem: setup, hosted checkout, commission and API refund", async ({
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
        billing_type: "onetime",
        billing_period: "once",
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
      .poll(async () => (await ledgerTextForClick(db, clickId)).toSorted(), {
        timeout: 120_000,
      })
      .toEqual([`earning ${commission} pending`, `earning ${commission} void refund`].toSorted());
  } finally {
    if (endpointId) {
      await creemApi("DELETE", `/webhooks/${endpointId}`).catch(() => undefined);
    }
    if (productId) {
      await creemApi("POST", `/products/${productId}/archive`).catch(() => undefined);
    }
  }
});
