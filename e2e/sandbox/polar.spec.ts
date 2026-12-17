import { randomBytes } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { settings } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { signInWithMagicLink } from "../support/auth";
import {
  ledgerTextForClick,
  partnerIdByEmail,
  programIdByName,
  referralCodeForPartner,
} from "../support/db";
import { env } from "../support/env";
import { eventually } from "../support/poll";
import { addPartnerViaUI, createSimpleProgram, field } from "../support/ui";

// The Polar sandbox money path: connect Polar through the setup page (creating the webhook
// endpoint through the API on the public tunnel), create a program and partner, create a
// Checkout Session carrying the click id in metadata, pay with Stripe's test card, check the
// commission, then refund the order through the Polar API and check the reversal.

const TOKEN = process.env.POLAR_SANDBOX_ACCESS_TOKEN ?? "";
const PRODUCT_ID = process.env.POLAR_SANDBOX_PRODUCT_ID ?? "";
const RUN = `br-e2e-${Date.now().toString(36)}`;
const SITE = "https://www.saas.example.com/";
const PARTNER_EMAIL = `${RUN}-partner@example.com`;
const API_BASE = "https://sandbox-api.polar.sh/v1";

async function polarApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      accept: "application/json",
      "polar-version": "2026-10",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`Polar ${method} ${path}: ${response.status} ${raw}`);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- typed per call site against the Polar API
  return (raw ? JSON.parse(raw) : null) as T;
}

/** Fills the Stripe test card in whichever frame hosts it (Polar's checkout uses Stripe). */
async function fillCard(page: Page) {
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          const card = frame.locator(
            'input[name="number"], input[name="cardnumber"], input[autocomplete="cc-number"]',
          );
          if ((await card.count().catch(() => 0)) > 0) return true;
        }
        return false;
      },
      { message: "Stripe card form", timeout: 60_000, intervals: [500, 1000, 2000] },
    )
    .toBe(true);
  for (const frame of page.frames()) {
    const number = frame.locator(
      'input[name="number"], input[name="cardnumber"], input[autocomplete="cc-number"]',
    );
    if ((await number.count().catch(() => 0)) === 0) continue;
    await number.first().fill("4242424242424242");
    const expiry = frame.locator(
      'input[name="expiry"], input[name="exp-date"], input[placeholder*="MM"], input[autocomplete="cc-exp"]',
    );
    if ((await expiry.count().catch(() => 0)) > 0) {
      await expiry.first().fill("12/34");
    }
    const cvc = frame.locator(
      'input[name="cvc"], input[name="cvcNumber"], input[placeholder*="CVC"], input[autocomplete="cc-csc"]',
    );
    if ((await cvc.count().catch(() => 0)) > 0) await cvc.first().fill("123");
    break;
  }
  const expiryOnPage = page.locator(
    'input[name="expiry"], input[name="exp-date"], input[placeholder*="MM"], input[autocomplete="cc-exp"]',
  );
  if ((await expiryOnPage.count().catch(() => 0)) > 0) {
    await expiryOnPage.first().fill("12/34");
  }
  const cvcOnPage = page.locator(
    'input[name="cvc"], input[name="cvcNumber"], input[placeholder*="CVC"], input[autocomplete="cc-csc"]',
  );
  if ((await cvcOnPage.count().catch(() => 0)) > 0) await cvcOnPage.first().fill("123");
}

async function payCheckout(page: Page, url: string) {
  await page.goto(url);
  const email = page.locator('input[type="email"], input[name="email"]');
  if ((await email.count().catch(() => 0)) > 0) {
    await email.first().fill(`${RUN}-buyer@example.com`);
  }
  const name = page.locator('input[name="name"], input[name="customer_name"]');
  if ((await name.count().catch(() => 0)) > 0) await name.first().fill("Polar Buyer");

  for (let step = 0; step < 6; step += 1) {
    await fillCard(page).catch(() => {});
    const payButton = page
      .getByRole("button", { name: /^(Pay|Subscribe|Confirm|Complete|Continue|Pay now|Start)/i })
      .last();
    if ((await payButton.count().catch(() => 0)) === 0) break;
    if (await payButton.isEnabled().catch(() => false)) {
      await payButton.click().catch(() => {});
    }
    await page.waitForTimeout(1500);
  }
}

async function trackClick(request: APIRequestContext, code: string): Promise<string> {
  const response = await request.post("/api/track/click", {
    headers: { "content-type": "application/json", origin: SITE.slice(0, -1) },
    data: { code, url: `${SITE}?via=${code}` },
  });
  expect(response.ok()).toBe(true);
  const body: unknown = await response.json();
  const clickId =
    typeof body === "object" && body !== null && "clickId" in body ? body.clickId : null;
  if (typeof clickId !== "string" || !clickId.startsWith("clk_")) {
    throw new Error(`no click for ${code}`);
  }
  return clickId;
}

test.describe.serial("Polar sandbox money path", () => {
  test("setup, checkout, commission, refund through the API", async ({
    browser,
    db,
    mail,
    request,
  }) => {
    test.skip(
      !TOKEN || !PRODUCT_ID,
      "POLAR_SANDBOX_ACCESS_TOKEN and POLAR_SANDBOX_PRODUCT_ID are required",
    );
    test.setTimeout(10 * 60_000);
    const externalCustomerId = `e2e-${RUN}-${randomBytes(4).toString("hex")}`;
    const ownerContext = await browser.newContext();
    const owner = await ownerContext.newPage();

    await db
      .update(settings)
      .set({
        businessName: "Acme",
        websiteUrl: SITE,
        onboardingCompletedAt: new Date(),
      })
      .where(eq(settings.id, 1));
    await signInWithMagicLink(owner, mail, env.ownerEmail);
    await expect(owner).toHaveURL(/\/admin\/?$/);

    await test.step("setup page saves the token and creates the webhook endpoint", async () => {
      await owner.goto("/admin/polar");
      await field(owner, "Polar access token").fill(TOKEN);
      await owner.getByRole("button", { name: "Save", exact: true }).click();
      await expect(owner.getByText("betterrewards created and manages this endpoint.")).toBeVisible(
        { timeout: 60_000 },
      );
      await expect(owner.getByText(`${env.appUrl}/api/webhooks/billing/polar`)).toBeVisible();
    });

    let programId = "";
    let referralCode = "";
    await test.step("program and partner", async () => {
      const programName = `${RUN} Program`;
      await createSimpleProgram(owner, {
        name: programName,
        destinationUrl: SITE,
        percent: 25,
        holdDays: 30,
      });
      programId = await eventually("the program", () => programIdByName(db, programName));
      await addPartnerViaUI(owner, {
        name: `${RUN} Partner`,
        email: PARTNER_EMAIL,
        programId,
      });
      const partnerId = await eventually("the partner", () =>
        partnerIdByEmail(db, PARTNER_EMAIL, programId),
      );
      referralCode = (await referralCodeForPartner(db, partnerId)) ?? "";
      if (!referralCode) throw new Error("partner has no referral code");
    });

    const clickId = await trackClick(request, referralCode);
    const checkout = await polarApi<{ id: string; url: string }>("POST", "/checkouts/", {
      products: [PRODUCT_ID],
      external_customer_id: externalCustomerId,
      metadata: { betterrewards_referral: clickId },
      customer_metadata: { betterrewards_referral: clickId },
      success_url: `${env.appUrl}/api/health?paid=1`,
    });
    expect(checkout.url).toMatch(/^https:\/\//);

    await payCheckout(owner, checkout.url);
    await eventually(
      "Polar to deliver order.paid and the commission",
      async () => {
        const lines = await ledgerTextForClick(db, clickId);
        return lines.some((line) => line.startsWith("earning ")) ? lines : null;
      },
      180_000,
    );

    const order = await eventually(
      "the paid Polar order",
      async () => {
        const list = await polarApi<{
          items?: Array<{
            id: string;
            status: string;
            paid: boolean;
            net_amount: number;
            refundable_amount?: number;
          }>;
        }>("GET", `/orders/?external_customer_id=${encodeURIComponent(externalCustomerId)}`);
        return list.items?.find((item) => item.paid && item.status === "paid") ?? null;
      },
      60_000,
    );

    await test.step("refund through the Polar API reverses the commission", async () => {
      const amount = order.refundable_amount ?? order.net_amount;
      expect(amount).toBeGreaterThan(0);
      await polarApi("POST", "/refunds/", {
        order_id: order.id,
        reason: "customer_request",
        amount,
      });
      await eventually(
        "the refund to reach the ledger",
        async () => {
          const lines = await ledgerTextForClick(db, clickId);
          return lines.some((line) => line.includes("void")) ? lines : null;
        },
        180_000,
      );
    });

    await owner.goto("/admin/commissions");
    await expect(
      owner.getByRole("row", { name: new RegExp(`${RUN} Partner`) }).first(),
    ).toBeVisible();
  });
});
