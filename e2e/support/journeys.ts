import type { APIRequestContext, Page } from "@playwright/test";
import { and, desc, eq } from "drizzle-orm";
import { clicks, users } from "../../apps/app/src/server/db/schema/index";
import { savePayeeDetails } from "../../apps/app/src/server/services/payees";
import { referralCodeForPartner, type Database } from "./db";
import { env } from "./env";
import { eventually } from "./poll";
import { seedFinishedSetup, seedPartner, seedProgram, seedRevenueCat } from "./seed";

// Building blocks of the app suite's money path: an instance with a program, a partner and
// RevenueCat switched on, a visitor's click and a purchase reported by a signed webhook. They
// use only the app's public endpoints (and its services to seed), so no external account.

export const PARTNER = { name: "Pat Partner", email: "pat@example.com" };
export const REVENUECAT_SECRET = "rc_e2e_app_webhook_secret_0123456789";

/** A finished setup, a 25% lifetime program with no hold, an approved partner, RevenueCat on. */
export async function seedMoneyPath(db: Database, ownerId: string) {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, { holdDays: 7 });
  const partnerId = await seedPartner(db, { programId: program.id, ownerId, ...PARTNER });
  await seedRevenueCat(db, ownerId, REVENUECAT_SECRET);
  const code = await referralCodeForPartner(db, partnerId);
  if (!code) throw new Error("the approved partner has no referral code");
  return { programId: program.id, partnerId, code };
}

/** A visitor follows the partner's link and the web snippet records the click; its id. */
export async function clickThrough(page: Page, db: Database, partnerId: string, code: string) {
  // The snippet page is served from the app's origin, as a site embedding it would be.
  await page.goto(`/api/health?via=${encodeURIComponent(code)}`);
  await page.setContent(`<script async src="/v1/br.js"></script><h1>Landing page</h1>`);
  return eventually("the partner's click", async () => {
    const [row] = await db
      .select({ id: clicks.id })
      .from(clicks)
      .where(eq(clicks.partnerId, partnerId))
      .orderBy(desc(clicks.createdAt))
      .limit(1);
    return row?.id ?? null;
  });
}

/** RevenueCat reports an app purchase that carries the click (as the SDK sets it). */
export async function reportPurchase(
  request: APIRequestContext,
  input: { clickId: string; transactionId: string; price: number },
) {
  const now = Date.now();
  const response = await request.post("/api/webhooks/billing/revenuecat", {
    headers: { authorization: `Bearer ${REVENUECAT_SECRET}` },
    data: {
      api_version: "1.0",
      event: {
        id: `evt_${input.transactionId}`,
        type: "INITIAL_PURCHASE",
        environment: "SANDBOX",
        store: "TEST_STORE",
        app_user_id: `user_${input.transactionId}`,
        original_app_user_id: `user_${input.transactionId}`,
        transaction_id: input.transactionId,
        original_transaction_id: input.transactionId,
        product_id: "acme_pro_monthly",
        currency: "USD",
        price_in_purchased_currency: input.price,
        purchased_at_ms: now,
        subscriber_attributes: {
          betterrewards_referral: { value: input.clickId, updated_at_ms: now },
        },
      },
    },
  });
  return response;
}

/** The partner's PayPal address, as they would save it in the portal. */
export async function seedPayoutMethod(db: Database, email: string) {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email)));
  if (!user) throw new Error(`no account for ${email}`);
  await savePayeeDetails(db, env.authSecret, user.id, {
    method: "paypal",
    details: `paypal.${email}`,
  });
}
