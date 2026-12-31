import { createHash, createPrivateKey, sign } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Page } from "@playwright/test";
import {
  createWaffoClient,
  WAFFO_API_BASE,
} from "../../apps/app/src/server/billing/providers/waffo/client";
import { billingEvents, programs, promotionCodes } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import {
  ledgerTextForClick,
  ledgerTextForCustomer,
  partnerIdByEmail,
  programIdByName,
  referralCodeForPartner,
} from "../support/db";
import { env } from "../support/env";
import { MERCHANT_SITE, openReferredMerchantPage } from "../support/merchant";
import { eventually, settle } from "../support/poll";
import { seedFinishedSetup } from "../support/seed";
import { addPartnerViaUI, field, submitFirstForm } from "../support/ui";
import { rsaKeyBytes, waffoCustomerKey } from "../../plugins/billing/waffo/src/index";

// The Waffo Pancake money path against a real store's test environment (see waffo.md): connect on
// /admin/waffo, which creates the webhook and imports the products; pay a one-time product for a
// referred click and refund it; buy a subscription with the partner's own discount code.

const merchantId = process.env.WAFFO_SANDBOX_MERCHANT_ID?.trim() ?? "";
const privateKey = process.env.WAFFO_SANDBOX_PRIVATE_KEY?.trim() ?? "";
const RUN = `br-e2e-${Date.now().toString(36)}`;
// The name becomes the partner's code, which must be free in the store on every run.
const PARTNER = {
  name: `Pat ${RUN.slice("br-e2e-".length)}`,
  email: "waffo-partner@acme.example.com",
};
const DELIVERY_MS = 180_000;

/** The calls a merchant's own server makes; the app's client has no use for them. */
async function waffoApi(path: string, payload: unknown): Promise<object> {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodyHash = createHash("sha256").update(body).digest("base64");
  const key = createPrivateKey({
    key: Buffer.from(rsaKeyBytes(privateKey)),
    format: "der",
    type: "pkcs8",
  });
  const response = await fetch(`${WAFFO_API_BASE}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-merchant-id": merchantId,
      "x-timestamp": timestamp,
      "x-signature": sign(
        "RSA-SHA256",
        Buffer.from(`POST\n${path}\n${timestamp}\n${bodyHash}`),
        key,
      ).toString("base64"),
    },
    body,
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  const answer: unknown = JSON.parse(text);
  const data: unknown =
    typeof answer === "object" && answer !== null ? Reflect.get(answer, "data") : null;
  if (typeof data !== "object" || data === null) throw new Error(`${path} returned no data`);
  return data;
}

/** Pays Waffo's hosted checkout with the test card that succeeds. */
async function payHostedCheckout(page: Page, url: string): Promise<void> {
  await page.goto(url);
  const card = await eventually(
    "the checkout's card form",
    async () => {
      for (const frame of page.frames()) {
        const input = frame.locator('input[aria-label="Card number"]');
        if (await input.isVisible().catch(() => false)) return frame;
      }
      return null;
    },
    60_000,
  );
  for (const [label, value] of [
    ["Card number", "4576750000000110"],
    ["Expiry", "1230"],
    ["CVV", "123"],
  ] as const) {
    const input = card.locator(`input[aria-label="${label}"]`);
    await input.click();
    await input.pressSequentially(value, { delay: 40 });
  }
  const name = card.locator("input:visible").last();
  if (!(await name.inputValue())) await name.fill("Test Buyer");
  await page
    .getByRole("button", { name: /^(Subscribe|Pay)/ })
    .first()
    .click();
}

const connect = (storeId: string) =>
  createWaffoClient({ merchantId, privateKey, storeId, mode: "sandbox" });

test("connects, earns from a click, reverses its refund, and credits a discount code", async ({
  browser,
  db,
  signedIn,
}) => {
  test.setTimeout(20 * 60_000);
  const { stores, environment } = await connect("").account();
  if (environment !== "test") throw new Error("WAFFO_SANDBOX_PRIVATE_KEY must be a test key");
  const storeId = process.env.WAFFO_SANDBOX_STORE_ID?.trim() || (stores[0]?.id ?? "");
  const client = connect(storeId);
  const products = (await client.listProducts()).filter(({ status }) => status === "active");
  const oneTime = products.find(({ billingPeriod }) => billingPeriod === null);
  const monthly = products.find(({ billingPeriod }) => billingPeriod === "monthly");
  if (!oneTime || !monthly) {
    throw new Error("The test store needs a one-time and a monthly product (see waffo.md)");
  }
  const checkout = async (input: Record<string, unknown>) => {
    const data = await waffoApi("/v1/actions/checkout/create-session", {
      storeId,
      currency: "USD",
      successUrl: MERCHANT_SITE,
      billingDetail: { country: "US", isBusiness: false, state: "CA", postcode: "94105" },
      ...input,
    });
    const url: unknown = Reflect.get(data, "checkoutUrl");
    if (typeof url !== "string") throw new Error("Waffo returned no checkout URL");
    return url;
  };
  const priceOf = (product: typeof oneTime) =>
    Math.round(
      Number(product.prices?.find(({ currency }) => currency === "USD")?.priceInfo?.amount) * 100,
    );

  await seedFinishedSetup(db);
  const owner = await signedIn(env.ownerEmail);
  try {
    await test.step("the owner connects the store", async () => {
      await owner.goto("/admin/waffo");
      await field(owner, "Merchant ID").fill(merchantId);
      await field(owner, "Waffo Pancake private key").fill(privateKey);
      await field(owner, "Store ID").fill(storeId);
      await owner.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        owner.getByText("betterrewards created and manages this endpoint."),
      ).toBeVisible();
      await expect(owner.getByText(oneTime.id)).toBeVisible();
      await test.info().attach("setup", {
        body: await owner.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    });

    const { partnerId, code } =
      await test.step("the owner makes a program with a discount, and a partner", async () => {
        await owner.goto("/admin/programs");
        await owner.getByRole("button", { name: "New program" }).click();
        await field(owner, "Name").fill(RUN);
        await field(owner, "Landing page URL").fill(MERCHANT_SITE);
        await field(owner, "Percent").fill("20");
        await owner.getByRole("checkbox", { name: "Customer discount" }).check();
        await field(owner, "Discount %").fill("10");
        await field(owner, "Months discounted").fill("3");
        await submitFirstForm(owner);
        const programId = await eventually("the program", () => programIdByName(db, RUN));
        await addPartnerViaUI(owner, { ...PARTNER, programId });
        const id = await eventually("the partner", () =>
          partnerIdByEmail(db, PARTNER.email, programId),
        );
        return {
          partnerId: id,
          code: await eventually("the referral code", () => referralCodeForPartner(db, id)),
        };
      });

    const visitorContext = await browser.newContext();
    const visitor = await visitorContext.newPage();
    const clickId = await test.step("a referred visitor pays once", async () => {
      const click = await openReferredMerchantPage(visitor, code, "<p>Pricing</p>");
      await payHostedCheckout(
        visitor,
        await checkout({
          productId: oneTime.id,
          buyerEmail: `${RUN}-click@example.com`,
          metadata: { betterrewards_referral: click },
        }),
      );
      const ledger = await eventually(
        "the commission",
        async () => {
          const rows = await ledgerTextForClick(db, click);
          return rows.length > 0 ? rows : null;
        },
        DELIVERY_MS,
      );
      expect(ledger).toEqual([`earning ${Math.round(priceOf(oneTime) * 0.2)} pending`]);
      return click;
    });

    await test.step("a buyer with the partner's discount code subscribes", async () => {
      const [promotion] = await db
        .select()
        .from(promotionCodes)
        .where(eq(promotionCodes.partnerId, partnerId));
      const email = `${RUN}-code@example.com`;
      // No click: only the code says who referred this buyer.
      await payHostedCheckout(
        visitor,
        await checkout({
          productId: monthly.id,
          buyerEmail: email,
          promotionCode: promotion?.code,
        }),
      );
      const ledger = await eventually(
        "the commission",
        async () => {
          const rows = await ledgerTextForCustomer(db, waffoCustomerKey(email) ?? "");
          return rows.length > 0 ? rows : null;
        },
        DELIVERY_MS,
      );
      const paid = Math.round(priceOf(monthly) * 0.9);
      expect(ledger).toEqual([`earning ${Math.round(paid * 0.2)} pending`]);
    });

    await test.step("a refund reverses its share of the commission", async () => {
      const [payment] = await db
        .select({ id: billingEvents.transactionId })
        .from(billingEvents)
        .where(
          and(eq(billingEvents.provider, "waffo"), eq(billingEvents.eventType, "order.completed")),
        );
      // A refund asked for right after the payment waits for Waffo's next half-hourly pass in the
      // test environment; minutes later it settles in seconds.
      await settle(5 * 60_000);
      await waffoApi("/v1/actions/refund-ticket/create-ticket", {
        paymentId: payment?.id,
        reason: "requested_by_customer",
        requestedAmount: { amount: "5.00", currency: "USD" },
      });
      const ledger = await eventually(
        "the reversal",
        async () => {
          const rows = await ledgerTextForClick(db, clickId);
          return rows.length > 1 ? rows : null;
        },
        DELIVERY_MS,
      );
      expect(ledger[1]).toBe("reversal -100 pending");
    });
    await visitorContext.close();

    await owner.goto("/admin/waffo");
    await expect(owner.getByText("refund.succeeded").first()).toBeVisible();
    await test.info().attach("events", {
      body: await owner.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    // Its webhook points at this run's tunnel (a store holds at most 20), and its code would work.
    const [program] = await db.select().from(programs).where(eq(programs.name, RUN));
    if (program?.couponId) {
      await waffoApi("/v1/actions/coupon/deactivate-coupon", { id: program.couponId });
    }
    for (const webhook of await client.listWebhooks()) {
      if (webhook.url.startsWith(env.appUrl)) await client.deleteWebhook(webhook.id);
    }
  }
});
