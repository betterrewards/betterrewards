import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Browser, Frame, Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { settings } from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { signInWithMagicLink } from "../support/auth";
import {
  clickSourceById,
  commissionableRevenueForClick,
  type Database,
  failedEventCount,
  ledgerTextForClick,
  partnerIdByEmail,
  processedEventCount,
  programIdByName,
  referralCodeForPartner,
  referralCountForPartner,
  referralIdForClick,
  subscriptionEventTypes,
  subscriptionStatusForReferral,
} from "../support/db";
import { env } from "../support/env";
import type { Mailbox } from "../support/mail";
import { eventually, settle } from "../support/poll";
import { addPartnerViaUI, createSimpleProgram } from "../support/ui";

// The RevenueCat path against a real RevenueCat project and its Test Store. RevenueCat sends its
// real webhooks to the instance through a public tunnel (e2e/sandbox/revenuecat.sh).
//
// TASK=check (a few minutes, on pushes) stops after the first purchases: a link click and a code
// typed in the app are both written to the subscriber as betterrewards_referral, as the SDK
// does, and Test Store purchases send INITIAL_PURCHASE, attributed and earning.
//
// TASK=lifecycle (the default, about 35 minutes, weekly and on demand) goes on: Test Store renews
// monthly subscriptions every 5 minutes (RENEWAL earns again), then expires them (EXPIRATION ends
// the referral, and the last RENEWAL, delivered after it, does not reopen it). Test Store has no
// trials, refunds or cancellations, so those run on RevenueCat Web Billing in sandbox
// (REVENUECAT_WEB_PURCHASE_LINK, a product with a free trial) while Test Store renews: a $0
// trial is attributed but earns nothing, the converted trial earns, a refund before approval
// voids, a refund after approval does not (Q4), and a trial cancelled in time is never charged.
//
// One real lifecycle in order (test.describe.serial): RevenueCat's own clocks drive it.

const TUNNEL = process.env.TUNNEL_URL ?? "";
const PUBLIC_KEY = process.env.REVENUECAT_TEST_PUBLIC_API_KEY ?? "";
const SECRET_KEY = process.env.REVENUECAT_V2_SECRET_KEY ?? "";
const PROJECT = process.env.REVENUECAT_PROJECT_ID ?? "";
const WEBHOOK_SECRET = process.env.REVENUECAT_WEBHOOK_SECRET ?? "";
const PRODUCT = process.env.REVENUECAT_TEST_PRODUCT_ID ?? "monthly";
/** Sandbox Web Purchase Link of a Web Billing offering whose product has a free trial. */
const WEB_LINK = (process.env.REVENUECAT_WEB_PURCHASE_LINK ?? "").replace(/\/+$/, "");
const TASK = process.env.TASK || "lifecycle";
/** The renewals, expiry and Web Billing steps, which wait on RevenueCat's clocks. */
const LIFECYCLE = TASK === "lifecycle";
/** Web Billing trials and refunds run within a lifecycle, when a Web Purchase Link is set. */
const WEB = LIFECYCLE && Boolean(WEB_LINK);
const RUN = `br-e2e-${Date.now().toString(36)}`;
const SITE = "https://www.saas.example.com/";

/** A field of a JSON value (`undefined` when any step is missing). */
function pick(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null || !(key in current)) return undefined;
    current = Object.entries(current).find(([name]) => name === key)?.[1];
  }
  return current;
}

/** A JSON string value, or "" when it is not a string. */
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Cleanup that must not stop the rest of the cleanup. */
const quietly = (request: Promise<unknown>) => request.catch(() => undefined);

async function call(url: string, method: string, token: string, body?: unknown, headers = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...headers,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`RevenueCat ${method} ${url}: ${response.status} ${raw}`);
  const json: unknown = raw ? JSON.parse(raw) : null;
  return json;
}

/** RevenueCat REST v1 with the Test Store public key, as the SDK calls it. */
const rcV1 = (method: string, path: string, body?: unknown) =>
  call(`https://api.revenuecat.com/v1${path}`, method, PUBLIC_KEY, body, { "x-platform": "ios" });

/** RevenueCat API v2 with the project's secret key. */
const rcV2 = (method: string, path: string, body?: unknown) =>
  call(`https://api.revenuecat.com/v2/projects/${PROJECT}${path}`, method, SECRET_KEY, body);

/** Test Store subscribers this run made, removed at the end. */
const subscribers: string[] = [];

/** Writes the attribution id on a RevenueCat customer, as the SDK does. */
async function attribute(appUserId: string, attributionId: string) {
  subscribers.push(appUserId);
  await rcV1("GET", `/subscribers/${encodeURIComponent(appUserId)}`);
  await rcV1("POST", `/subscribers/${encodeURIComponent(appUserId)}/attributes`, {
    attributes: { betterrewards_referral: { value: attributionId } },
  });
}

type Buyer = { appUserId: string; attributionId: string; referralId?: string };

/** A Test Store subscriber with betterrewards_referral set, then a purchase of PRODUCT. */
async function subscribe(label: string, attributionId: string): Promise<Buyer> {
  const appUserId = `${RUN}-${label}`;
  await attribute(appUserId, attributionId);
  // Test Store only accepts tokens shaped like the SDK's ("test_…").
  const receipt = await rcV1("POST", "/receipts", {
    app_user_id: appUserId,
    fetch_token: `test_br_${label}_${randomBytes(8).toString("hex")}`,
    product_id: PRODUCT,
    price: 10,
    currency: "USD",
  });
  if (pick(receipt, "subscriber", "subscriptions", PRODUCT, "store") !== "test_store") {
    throw new Error(`no Test Store subscription for ${label}`);
  }
  return { appUserId, attributionId };
}

/** Records a click on a partner's link, as the snippet does. */
async function clickFor(code: string): Promise<string> {
  const response = await fetch(`${env.appUrl}/api/track/click`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
    body: JSON.stringify({ code, url: `${SITE}?via=${code}` }),
  });
  const clickId = text(pick(await response.json(), "clickId"));
  if (!clickId.startsWith("clk_")) throw new Error(`no click for ${code}`);
  return clickId;
}

/** Stripe's card form inside the Web Billing checkout (Stripe draws it in an iframe). */
async function cardFrame(page: Page): Promise<Frame> {
  return eventually(
    "Stripe's card form",
    async () => {
      for (const frame of page.frames()) {
        const number = frame.locator('input[name="number"], input[autocomplete="cc-number"]');
        if (await number.count().catch(() => 0)) return frame;
      }
      return null;
    },
    60_000,
  );
}

/**
 * Buys the Web Billing product through the sandbox Web Purchase Link, as a customer would: email,
 * then a Stripe test card. The checkout is RevenueCat's and Stripe's UI, not ours, so its
 * optional screens are handled as they come.
 */
async function buyOnWeb(browser: Browser, label: string, attributionId: string): Promise<Buyer> {
  const appUserId = `${RUN}-web-${label}`;
  await attribute(appUserId, attributionId);
  const email = `${appUserId}@example.com`;
  const page = await (await browser.newContext()).newPage();
  await page.goto(
    `${WEB_LINK}/${encodeURIComponent(appUserId)}?email=${encodeURIComponent(email)}`,
  );

  // The link opens on its package selection page, even for an offering with a single package.
  const pkg = page
    .locator('[data-package-card="true"]')
    .first()
    .or(page.getByRole("button", { name: /subscription|start free trial/i }).first());
  // The selection page renders asynchronously; wait for the card before deciding.
  await pkg.waitFor({ timeout: 30_000 }).catch(() => undefined);
  if (await pkg.isVisible().catch(() => false)) {
    await pkg.click();
    await page.waitForURL(/\/checkout/, { timeout: 30_000 });
  }
  // The email comes from the link; ask for it only if the checkout still does.
  const emailInput = page.locator('input[type="email"], input[name="email"]').first();
  if (await emailInput.isVisible().catch(() => false)) {
    if (!(await emailInput.inputValue())) await emailInput.fill(email);
    const next = page.getByRole("button", { name: /continue|next/i }).first();
    if (await next.isVisible().catch(() => false)) await next.click();
  }

  const frame = await cardFrame(page);
  const fill = async (selector: string, value: string) => {
    const input = frame.locator(selector).first();
    if (await input.count()) await input.fill(value);
  };
  await fill('input[name="number"], input[autocomplete="cc-number"]', "4242424242424242");
  await fill('input[name="expiry"], input[autocomplete="cc-exp"]', "12 / 34");
  await fill('input[name="cvc"], input[autocomplete="cc-csc"]', "123");
  const country = frame.locator('select[name="country"]').first();
  if (await country.count()) await country.selectOption("US").catch(() => undefined);
  await fill('input[name="postalCode"], input[autocomplete="postal-code"]', "94107");
  await page
    .getByRole("button", { name: /start|trial|pay|subscribe|purchase|confirm/i })
    .last()
    .click();
  return { appUserId, attributionId };
}

/** The customer's Web Billing subscription id, through API v2. */
async function webSubscriptionId(appUserId: string): Promise<string> {
  const list = pick(
    await rcV2("GET", `/customers/${encodeURIComponent(appUserId)}/subscriptions`),
    "items",
  );
  const items = Array.isArray(list) ? list : [];
  const sub = items.find((item) => pick(item, "store") === "rc_billing") ?? items[0];
  const id = pick(sub, "id");
  if (typeof id !== "string") throw new Error(`no Web Billing subscription for ${appUserId}`);
  return id;
}

test.describe.serial("revenuecat end-to-end", () => {
  let db: Database;
  let mail: Mailbox;
  let owner: Page;
  let partnerId: string;
  let code: string;
  let ivyCode: string;
  let webhookId = "";
  let clickId: string;
  let typedId: string;
  let purchasedAt: number;
  let buyers: { label: string; buyer: Buyer }[] = [];
  const web: Record<"refunded" | "cancelled" | "approved", Buyer> = {
    refunded: { appUserId: "", attributionId: "" },
    cancelled: { appUserId: "", attributionId: "" },
    approved: { appUserId: "", attributionId: "" },
  };

  const ledgerFor = (attributionId: string) => ledgerTextForClick(db, attributionId);
  const eventCount = (
    referralId: string,
    match: { eventType?: string; outcome?: Record<string, string> },
  ) => processedEventCount(db, "revenuecat", referralId, match);
  /** A buyer's referral, once RevenueCat's first event has made it. */
  const referralOf = (buyer: Buyer) => {
    if (buyer.referralId) return buyer.referralId;
    throw new Error(`no referral yet for ${buyer.appUserId}`);
  };

  test.beforeAll(async ({ browser, db: shared, mail: inbox }) => {
    for (const [name, value] of Object.entries({
      TUNNEL,
      PUBLIC_KEY,
      SECRET_KEY,
      PROJECT,
      WEBHOOK_SECRET,
    })) {
      if (!value) throw new Error(`${name} is required (run e2e/sandbox/revenuecat.sh)`);
    }
    if (TASK !== "check" && TASK !== "lifecycle")
      throw new Error("TASK must be check or lifecycle");
    db = shared;
    mail = inbox;
    owner = await (await browser.newContext()).newPage();
  });

  test("owner: a 30% lifetime program with a 30-day hold, and a partner", async () => {
    await db
      .update(settings)
      .set({ businessName: "Acme", websiteUrl: SITE, onboardingCompletedAt: new Date() })
      .where(eq(settings.id, 1));
    await signInWithMagicLink(owner, mail, env.ownerEmail);
    await createSimpleProgram(owner, {
      name: `${RUN} App`,
      destinationUrl: SITE,
      percent: 30,
      paysOn: "lifetime",
      holdDays: 30,
    });
    const programId = await eventually("program", () => programIdByName(db, `${RUN} App`));
    await addPartnerViaUI(owner, { name: "Remy Revenue", email: "remy@example.com", programId });
    partnerId = await eventually("partner", () =>
      partnerIdByEmail(db, "remy@example.com", programId),
    );
    code = await eventually("Remy's code", () => referralCodeForPartner(db, partnerId));

    // Commissions under a program with no hold are approved by the next scheduled run (every
    // minute here), for the refund after approval.
    test.skip(!WEB, "no Web Billing link: the program without a hold is not needed");
    await createSimpleProgram(owner, {
      name: `${RUN} App instant`,
      destinationUrl: SITE,
      percent: 30,
      paysOn: "lifetime",
      holdDays: 0,
    });
    const instantId = await eventually("program with no hold", () =>
      programIdByName(db, `${RUN} App instant`),
    );
    await addPartnerViaUI(owner, {
      name: "Ivy Instant",
      email: "ivy@example.com",
      programId: instantId,
    });
    const ivyId = await eventually("partner Ivy", () =>
      partnerIdByEmail(db, "ivy@example.com", instantId),
    );
    ivyCode = await eventually("Ivy's code", () => referralCodeForPartner(db, ivyId));
  });

  test("RevenueCat: a webhook integration to this instance", async () => {
    const webhook = await rcV2("POST", "/integrations/webhooks", {
      name: RUN,
      url: `${TUNNEL}/api/webhooks/billing/revenuecat`,
      authorization_header: `Bearer ${WEBHOOK_SECRET}`,
      environment: "sandbox",
    });
    webhookId = text(pick(webhook, "id"));
    expect(webhookId, "webhook integration created through API v2").toBeTruthy();
  });

  test("attribution: a link click and a code typed in the app", async () => {
    clickId = await clickFor(code);
    const typed = await fetch(`${env.appUrl}/api/track/attribution`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://www.saas.example.com" },
      body: JSON.stringify({ code }),
    });
    typedId = text(pick(await typed.json(), "attributionId"));
    expect(typedId).toMatch(/^clk_/);
    // Recorded as a code, outside the link click funnel.
    expect(await clickSourceById(db, typedId)).toBe("code");
  });

  test("Test Store purchases: INITIAL_PURCHASE attributes and earns", async () => {
    purchasedAt = Date.now();
    buyers = [
      { label: "link click", buyer: await subscribe("link", clickId) },
      { label: "typed code", buyer: await subscribe("code", typedId) },
    ];
    for (const { label, buyer } of buyers) {
      await expect
        .poll(async () => (await ledgerFor(buyer.attributionId)).length, {
          message: `INITIAL_PURCHASE for the ${label}`,
          timeout: 180_000,
        })
        .toBeGreaterThan(0);
      const revenue = await commissionableRevenueForClick(db, buyer.attributionId);
      expect(revenue, `${label}: what the rate applies to`).toBeGreaterThan(0);
      // 30% of the commissionable revenue, pending, for Remy.
      expect((await ledgerFor(buyer.attributionId))[0]).toBe(
        `earning ${Math.floor(((revenue ?? 0) * 3000) / 10_000)} pending`,
      );
    }
    expect(await referralCountForPartner(db, partnerId), "one referral per buyer").toBe(2);
  });

  test("Web Billing sandbox: a free trial starts with a $0 INITIAL_PURCHASE", async ({
    browser,
  }) => {
    test.skip(!WEB, "no Web Billing link");
    web.refunded = await buyOnWeb(browser, "refund", await clickFor(code));
    web.cancelled = await buyOnWeb(browser, "cancel", await clickFor(code));
    web.approved = await buyOnWeb(browser, "approved", await clickFor(ivyCode));
    for (const [label, buyer] of Object.entries(web)) {
      buyer.referralId = await eventually(
        `INITIAL_PURCHASE for the ${label} buyer`,
        async () => {
          const id = await referralIdForClick(db, buyer.attributionId);
          return id && (await eventCount(id, { eventType: "INITIAL_PURCHASE" })) > 0 ? id : null;
        },
        240_000,
      );
      // The trial is attributed but earns nothing.
      expect(
        await eventCount(buyer.referralId, {
          outcome: { reason: "nothing_paid", periodType: "TRIAL" },
        }),
      ).toBe(1);
      expect(await ledgerFor(buyer.attributionId)).toEqual([]);
    }
  });

  test("Web Billing: a trial cancelled through API v2 is not charged", async () => {
    test.skip(!WEB, "no Web Billing link");
    await rcV2(
      "POST",
      `/subscriptions/${await webSubscriptionId(web.cancelled.appUserId)}/actions/cancel`,
    );
  });

  test("Test Store renews every 5 minutes: RENEWAL earns again", async () => {
    test.skip(!LIFECYCLE, "TASK=check stops after the first purchases");
    for (const { label, buyer } of buyers) {
      // A second commission, without the device.
      await expect
        .poll(async () => (await ledgerFor(buyer.attributionId)).length, {
          message: `a RENEWAL for the ${label}`,
          timeout: 12 * 60_000,
        })
        .toBeGreaterThanOrEqual(2);
    }
  });

  test("Web Billing: the trial converts, and the first paid RENEWAL earns", async () => {
    test.skip(!WEB, "no Web Billing link");
    for (const label of ["refunded", "approved"] as const) {
      const buyer = web[label];
      const [row] = await eventually(
        `the ${label} buyer's trial to convert`,
        async () => {
          const rows = await ledgerFor(buyer.attributionId);
          return rows.length > 0 ? rows : null;
        },
        12 * 60_000,
      );
      // Ivy's program has no hold: the approval job may approve her commission at once.
      expect(row).toMatch(
        label === "approved"
          ? /^earning [1-9]\d* (pending|approved)$/
          : /^earning [1-9]\d* pending$/,
      );
    }
  });

  test("Web Billing: a refund before approval voids the commission", async () => {
    test.skip(!WEB, "no Web Billing link");
    await rcV2(
      "POST",
      `/subscriptions/${await webSubscriptionId(web.refunded.appUserId)}/actions/refund`,
    );
    await expect
      .poll(async () => (await ledgerFor(web.refunded.attributionId)).at(-1), {
        message: "the refund's CANCELLATION",
        timeout: 10 * 60_000,
      })
      .toMatch(/ void revenuecat_refund$/);
    // The refunded payment's commission is void; earlier ones stay.
    for (const row of (await ledgerFor(web.refunded.attributionId)).slice(0, -1)) {
      expect(row).toMatch(/ pending$/);
    }
  });

  test("Web Billing: a refund after approval leaves the commission (decision Q4)", async () => {
    test.skip(!WEB, "no Web Billing link");
    const referralId = referralOf(web.approved);
    await expect
      .poll(async () => (await ledgerFor(web.approved.attributionId))[0], {
        message: "Ivy's commission approved",
        timeout: 5 * 60_000,
      })
      .toMatch(/ approved$/);
    const before = await ledgerFor(web.approved.attributionId);
    await rcV2(
      "POST",
      `/subscriptions/${await webSubscriptionId(web.approved.appUserId)}/actions/refund`,
    );
    await expect
      .poll(() => eventCount(referralId, { eventType: "CANCELLATION" }), {
        message: "the refund's CANCELLATION processed",
        timeout: 10 * 60_000,
      })
      .toBeGreaterThan(0);
    const after = await ledgerFor(web.approved.attributionId);
    expect(after, "the approved commission is unchanged").toEqual(before);
  });

  test("Web Billing: the cancelled trial ends without a payment", async () => {
    test.skip(!WEB, "no Web Billing link");
    const referralId = referralOf(web.cancelled);
    await expect
      .poll(() => eventCount(referralId, { eventType: "EXPIRATION" }), { timeout: 10 * 60_000 })
      .toBeGreaterThan(0);
    expect(await subscriptionStatusForReferral(db, referralId)).toBe("expired");
    expect(await ledgerFor(web.cancelled.attributionId)).toEqual([]);
    expect(await subscriptionEventTypes(db, "revenuecat", referralId)).not.toContain("RENEWAL");
  });

  test("Test Store lets the subscription lapse: EXPIRATION ends the referral", async () => {
    test.skip(!LIFECYCLE, "TASK=check stops after the first purchases");
    // Test Store renews a few times, then expires the subscription. It delivers the last RENEWAL
    // after the EXPIRATION, which must still earn but not reopen the subscription.
    const deadline = purchasedAt + 45 * 60_000;
    for (const { label, buyer } of buyers) {
      const referralId = await eventually(`${label}'s referral`, () =>
        referralIdForClick(db, buyer.attributionId),
      );
      buyer.referralId = referralId;
      await expect
        .poll(() => eventCount(referralId, { eventType: "EXPIRATION" }), {
          message: `EXPIRATION for the ${label}`,
          timeout: Math.max(60_000, deadline - Date.now()),
        })
        .toBeGreaterThan(0);
    }
    // Test Store's late last RENEWAL arrives up to about a minute after the EXPIRATION.
    await settle(90_000);
    for (const { label, buyer } of buyers) {
      const referralId = referralOf(buyer);
      const rows = await ledgerFor(buyer.attributionId);
      const renewals = await eventCount(referralId, { eventType: "RENEWAL" });
      expect(
        await subscriptionStatusForReferral(db, referralId),
        `${label}: the referral ends`,
      ).toBe("expired");
      expect(renewals, `${label}: renewed before it lapsed`).toBeGreaterThanOrEqual(2);
      // One commission for the first payment and one per renewal, all still pending.
      expect(rows).toHaveLength(1 + renewals);
      expect(await eventCount(referralId, { outcome: { result: "earned" } })).toBe(rows.length);
      for (const row of rows) expect(row).toMatch(/^earning \d+ pending$/);
    }
    expect(await failedEventCount(db, "revenuecat"), "no RevenueCat webhook failed").toBe(0);
  });

  test("recording a replay fixture of the run", () => {
    test.skip(!(LIFECYCLE && process.env.RECORD_FIXTURE), "no fixture recording configured");
    execFileSync("pnpm", ["exec", "tsx", "test/recorded/record.ts"], {
      cwd: fileURLToPath(new URL("../../apps/app", import.meta.url)),
      stdio: "inherit",
      env: {
        ...process.env,
        PROVIDER: "revenuecat",
        SCENARIO: WEB
          ? "RevenueCat Test Store renewals to expiry, Web Billing trials, refunds and a cancelled trial"
          : "RevenueCat Test Store renewals to expiry",
        EVENTS_FILE: process.env.RECORD_EVENTS,
        WEBHOOK_PATH: "/api/webhooks/billing/revenuecat",
        PARTNER_EMAILS: "remy@example.com,ivy@example.com",
        LIVE_DATABASE_URL: env.databaseUrl,
        TEST_DATABASE_URL: env.databaseUrl,
        OUT: process.env.RECORD_FIXTURE,
      },
    });
  });

  test.afterAll(async () => {
    if (webhookId) await quietly(rcV2("DELETE", `/integrations/webhooks/${webhookId}`));
    for (const id of subscribers)
      await quietly(rcV2("DELETE", `/customers/${encodeURIComponent(id)}`));
  });
});
