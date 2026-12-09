// End-to-end onboarding journeys against a real stack and browser. Drives the owner setup
// wizard through brand, all four billing tabs (platform defaults/selections), fake-but-valid
// Apple/Google credentials, RevenueCat's generated webhook secret, the first program, the web
// install check, manual payouts and launch; then the partner wizard through profile + proof,
// application, owner approval, payout method, approved links, link tracking and the portal.
import { createRunner } from "../_lib/runner.mjs";

import { chromium } from "playwright-core";
import { test } from "@playwright/test";

const APP = process.env.APP_URL ?? "http://localhost:3201";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8226";
const PG = process.env.POSTGRES_CONTAINER ?? "br-e2e-onboarding-postgres-1";
const PARTNER_EMAIL = "pat@example.com";
const LANDING = "https://www.saas.example.com/";

const { db, check, sleep, waitFor } = createRunner({
  postgresContainer: PG,
  pollMs: 1000,
  timeoutMs: 120_000,
});

async function mailTo(to, after, subject) {
  return waitFor(`mail to ${to} (${subject})`, async () => {
    const list = await (
      await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)
    ).json();
    const message = list.messages?.find(
      (m) => new Date(m.Created) > after && subject.test(m.Subject),
    );
    return message ? (await fetch(`${MAIL}/api/v1/message/${message.ID}`)).json() : null;
  });
}

async function signIn(page, email) {
  const started = new Date();
  await page.goto(`${APP}/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await page.getByText(/Check your inbox/).waitFor();
  const mail = await mailTo(email, started, /sign[- ]in/i);
  await page.goto(mail.Text.match(/https?:\/\/\S+/)[0]);
  await page.waitForLoadState("networkidle");
  check(true, `${email} signed in`);
}

/** The input of a kit `Field`: the first control next to the label with this exact text. */
const field = (page, label) =>
  page
    .locator(
      `xpath=(//label[normalize-space()="${label}"]/..//*[self::input or self::select or self::textarea])[1]`,
    )
    .first();

const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

test.describe.serial("onboarding journeys", () => {
  let browser;
  let owner;
  let partner;
  let started;
  test.beforeAll(async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
    started = new Date();
    owner = await (await browser.newContext({ locale: "en-US" })).newPage();
    partner = await (await browser.newContext({ locale: "en-US" })).newPage();
  });
  test.afterAll(async () => {
    await browser.close();
  });
  test("owner: brand step requires the company name and website", async () => {
    await signIn(owner, "owner@acme.example.com");
    await owner.waitForURL(/\/admin\/onboarding/);
    check(true, "a new owner starts in the setup wizard");
    await owner.click('form button[type="submit"]:has-text("Save & continue")');
    await sleep(300);
    check(owner.url().includes("/admin/onboarding"), "brand step blocks an empty submit");

    await field(owner, "Product name").fill("Acme Analytics");
    await field(owner, "Website").fill(LANDING);
    await field(owner, "About your product").fill("Privacy-first analytics for product teams.");
    await owner.click('form button[type="submit"]:has-text("Save & continue")');
    await owner.waitForURL(/step=billing/);
    const savedBrand = await waitFor(
      "brand saved",
      () => db("select business_name from settings"),
      15_000,
    );
    check(savedBrand === "Acme Analytics", `brand saved (${savedBrand})`);
  });
  test("owner: billing tabs, platform defaults and platform selection", async () => {
    const tab = (name) => owner.locator("button[aria-pressed]").filter({ hasText: name }).first();
    for (const name of ["Stripe", "RevenueCat", "Apple App Store", "Google Play"]) {
      check(await tab(name).isVisible(), `${name} tab is available`);
    }

    // Stripe: Web by default. Save a changed selection to exercise the picker even though the
    // real Stripe connection needs a test key and is covered by scripts/e2e-stripe.
    await tab("Stripe").click();
    check(await owner.getByTestId("billing-platform-web").isChecked(), "Stripe defaults to Web");
    check(!(await owner.getByTestId("billing-platform-ios").isChecked()), "Stripe is not iOS");
    await owner.getByTestId("billing-platform-ios").check();
    await owner.getByTestId("billing-platforms-save-stripe").click();
    await waitFor("Stripe platforms", () => {
      return (
        db(
          "select array_to_string(platforms, ',') from billing_provider_platforms where provider = 'stripe'",
        ) === "web,ios"
      );
    });
    await owner.getByTestId("billing-platform-ios").uncheck();
    await owner.getByTestId("billing-platforms-save-stripe").click();
    await waitFor("Stripe platforms restored", () => {
      return (
        db(
          "select array_to_string(platforms, ',') from billing_provider_platforms where provider = 'stripe'",
        ) === "web"
      );
    });

    // RevenueCat: iOS + Android by default, then the owner changes it to Web + iOS.
    await tab("RevenueCat").click();
    check(
      await owner.getByTestId("billing-platform-ios").isChecked(),
      "RevenueCat defaults to iOS",
    );
    check(
      await owner.getByTestId("billing-platform-android").isChecked(),
      "RevenueCat defaults to Android",
    );
    check(
      !(await owner.getByTestId("billing-platform-web").isChecked()),
      "RevenueCat does not default to Web",
    );
    await owner.getByTestId("billing-platform-web").check();
    await owner.getByTestId("billing-platform-android").uncheck();
    await owner.getByTestId("billing-platforms-save-revenuecat").click();
    await waitFor("RevenueCat platforms", () => {
      return (
        db(
          "select array_to_string(platforms, ',') from billing_provider_platforms where provider = 'revenuecat'",
        ) === "web,ios"
      );
    });
    await owner.getByRole("button", { name: "Enable & generate webhook secret" }).click();
    await waitFor("RevenueCat configured", () => {
      return (
        db("select enabled::text from billing_provider_configs where provider = 'revenuecat'") ===
        "true"
      );
    });
    check(true, "RevenueCat enabled with a generated webhook secret");

    // Apple: iOS by default. The key is uploaded under Apple's file name, which gives the Key ID.
    // Placeholder credentials are structurally valid; the read-only App Store Connect check that
    // follows a save fails quietly with them.
    await tab("Apple App Store").click();
    check(await owner.getByTestId("billing-platform-ios").isChecked(), "App Store defaults to iOS");
    check(
      !(await owner.getByTestId("billing-platform-android").isChecked()),
      "App Store is not Android",
    );
    check(!(await owner.getByTestId("billing-platform-web").isChecked()), "App Store is not Web");
    await owner.getByLabel("4. Your app", { exact: true }).fill("com.acme.ios");
    await owner.getByLabel("2. Upload the .p8 file", { exact: true }).setInputFiles({
      name: "AuthKey_ABCDE12345.p8",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("placeholder-apple-p8-for-onboarding-e2e"),
    });
    await owner.getByText("ABCDE12345").first().waitFor();
    await owner
      .getByLabel("3. Issuer ID", { exact: true })
      .fill("00000000-0000-0000-0000-000000000000");
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await waitFor("Apple IAP configured", () => {
      return (
        db("select enabled::text from billing_provider_configs where provider = 'apple_iap'") ===
        "true"
      );
    });
    check(true, "Apple App Store saved");
    check(
      db("select config->>'keyId' from billing_provider_configs where provider = 'apple_iap'") ===
        "ABCDE12345",
      "Key ID read from the uploaded file name",
    );

    // Google Play: Android by default.
    await tab("Google Play").click();
    check(
      await owner.getByTestId("billing-platform-android").isChecked(),
      "Google Play defaults to Android",
    );
    check(!(await owner.getByTestId("billing-platform-ios").isChecked()), "Google Play is not iOS");
    await owner.getByLabel("Android Package Name", { exact: true }).fill("com.acme.android");
    await owner.getByLabel("Google Cloud Service Account JSON", { exact: true }).fill(
      JSON.stringify({
        type: "service_account",
        client_email: "play@acme.iam.gserviceaccount.com",
        private_key: "placeholder-google-private-key",
      }),
    );
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await waitFor("Google Play configured", () => {
      return (
        db("select enabled::text from billing_provider_configs where provider = 'google_play'") ===
        "true"
      );
    });
    check(true, "Google Play saved");
    await owner.getByText("3 connected", { exact: true }).waitFor();
    check(
      db(
        "select string_agg(provider, ',' order by provider) from billing_provider_configs where enabled",
      ) === "apple_iap,google_play,revenuecat",
      "three non-Stripe providers are connected",
    );
  });
  test("owner: first program", async () => {
    await owner.getByRole("button", { name: "Continue", exact: true }).click();
    await owner.waitForURL(/step=program/);
    await field(owner, "Name").fill("Acme Partner Program");
    await field(owner, "Landing page URL").fill(LANDING);
    await field(owner, "Percent").fill("25");
    await owner.click('button:has-text("Create program & continue")');
    await owner.waitForURL(/step=install/);
    const programSlug = db("select slug from programs limit 1");
    check(Boolean(programSlug), `program created (${programSlug})`);
  });
  test("owner: web install check", async () => {
    await owner.getByRole("button", { name: "Mobile (iOS & Android)", exact: true }).click();
    check(
      await owner.getByText("1. Install the SDK and add the plugin").isVisible(),
      "mobile tracking is recognized",
    );
    await owner.getByRole("button", { name: "Web (Stripe)", exact: true }).click();
    const testLink = await owner.locator('a:has-text("Open test page")').getAttribute("href");
    if (!testLink) throw new Error("install test link is missing");
    const checkCode = new URL(testLink).searchParams.get("via");
    if (!checkCode) throw new Error("install test link has no via code");
    // Serve the snippet page from the app origin: a public test domain would be blocked by
    // Chromium's private-network rules when it tries to call localhost.
    await owner.goto(`${APP}/api/health?via=${encodeURIComponent(checkCode)}`);
    await owner.setContent(`<script async src="/v1/br.js"></script><h1>Install test</h1>`);
    await waitFor("install check recorded", () => {
      return db("select (install_verified_at is not null)::text from settings") === "true";
    });
    await owner.goto(`${APP}/admin/onboarding?step=install`);
    await owner.getByRole("button", { name: "Web (Stripe)", exact: true }).click();
    await waitFor("install status verified", async () => {
      return /Working: the snippet reported/i.test(
        (await owner.getByTestId("install-status").textContent()) ?? "",
      );
    });
    check(true, "the web snippet reports its origin");
    await owner
      .getByRole("button", { name: /^(Continue|Skip for now)$/ })
      .first()
      .click();
  });
  test("owner: manual payouts and launch", async () => {
    await owner.waitForURL(/step=payouts/);
    await owner.getByRole("button", { name: "Skip, use manual payouts" }).click();
    await owner.waitForURL(/step=launch/);
    // Fake store credentials save but no store event has arrived, so readiness is not all green:
    // the launch page says so and offers to finish later.
    await owner.getByText(/no commission is recorded until every item above is done/).waitFor();
    check(true, "mobile-only billing is not launch-ready until a store event proves it");
    check(
      await owner.getByText(/Store events reach betterrewards/).isVisible(),
      "launch readiness shows mobile store events",
    );
    await owner.getByRole("button", { name: "Finish later, go to the dashboard" }).click();
    await owner.waitForURL(/\/admin\/?$/);
    check(
      db("select (onboarding_completed_at is not null)::text from settings") === "true",
      "owner onboarding completed",
    );
    check(
      db("select count(*) from audit_events where type = 'onboarding.admin_completed'") === "1",
      "owner completion audited",
    );
  });
  test("partner: profile, proof, program application", async () => {
    await signIn(partner, PARTNER_EMAIL);
    await partner.waitForURL(/\/portal\/onboarding/);
    check(true, "a new partner starts in the setup wizard");
    await partner.fill("#profile-display-name", "Pat Partner");
    await partner.fill(
      "#profile-bio",
      "A weekly newsletter and YouTube channel for SaaS founders and operators.",
    );
    await partner
      .locator('input[aria-label="Channel URL"]')
      .first()
      .fill("https://news.example.com/pat");
    await partner.locator('input[type="file"]').first().setInputFiles({
      name: "audience.png",
      mimeType: "image/png",
      buffer: SAMPLE_PNG,
    });
    await waitFor("partner proof uploaded", () => {
      return db("select count(*) from partner_proof_files") === "1";
    });
    check(true, "partner proof file uploaded");
    await partner.click('form button[type="submit"]:has-text("Save & continue")');
    await partner.waitForURL(/step=program/);
    await partner.click('button:has-text("Apply & continue")');
    await partner.waitForURL(/step=payout/);
    check(
      db(`select status from partners where email = '${PARTNER_EMAIL}'`) === "pending",
      "application submitted for review",
    );
  });
  test("owner: approves the partner", async () => {
    await owner.goto(`${APP}/admin/partners`);
    const partnerRow = owner.locator("tr", { hasText: PARTNER_EMAIL });
    await partnerRow.getByRole("button", { name: "Approve", exact: true }).click();
    await waitFor("partner approved", () => {
      return db(`select status from partners where email = '${PARTNER_EMAIL}'`) === "approved";
    });
    check(true, "owner approves the application");
  });
  test("partner: payout method, live link and portal", async () => {
    await partner.selectOption("#ob-payee-method", "wise");
    await partner.fill("#ob-payee-details", "pat@wise.example.com");
    await partner.locator('form:has(#ob-payee-method) button[type="submit"]').click();
    await partner.waitForURL(/step=share/);
    await partner.getByText("You're approved — start sharing!", { exact: true }).waitFor();
    check(true, "approved partner sees live links");
    const linkHref = await partner.locator('a:has-text("Open my link")').getAttribute("href");
    if (!linkHref) throw new Error("approved partner has no referral link");
    const linkCode = new URL(linkHref).searchParams.get("via");
    if (!linkCode) throw new Error("referral link has no via code");
    const testPage = await partner.context().newPage();
    await testPage.goto(`${APP}/api/health?via=${encodeURIComponent(linkCode)}`);
    await testPage.setContent(`<script async src="/v1/br.js"></script><h1>Landing page</h1>`);
    await waitFor("partner link click", () => {
      return (
        db(
          `select count(*) from clicks where partner_id = (select id from partners where email = '${PARTNER_EMAIL}')`,
        ) !== "0"
      );
    });
    await testPage.close();
    await partner.reload();
    await partner.waitForSelector("text=/Tracking works/", { timeout: 30_000 });
    check(true, "the partner link records a click");
    await partner.getByRole("button", { name: "Enter partner portal" }).click();
    await partner.waitForURL(/\/portal\/?$/);
    check(
      db(
        `select (onboarding_completed_at is not null)::text from users where email = '${PARTNER_EMAIL}'`,
      ) === "true",
      "partner onboarding completed",
    );
    await mailTo(PARTNER_EMAIL, started, /approved|welcome/i);
    check(true, "partner receives the approval email");

    console.info("\nALL ONBOARDING CHECKS PASSED");
  });
});
