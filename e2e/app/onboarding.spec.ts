import { expect, test } from "../fixtures";
import {
  auditEventCount,
  businessNameSetting,
  clickCountForPartnerEmail,
  enabledProviders,
  firstProgramSlug,
  installVerified,
  onboardingCompleted,
  partnerProofCount,
  partnerStatusByEmail,
  providerConfigValue,
  providerEnabled,
  providerPlatforms,
  userOnboardingCompleted,
} from "../support/db";
import { env } from "../support/env";
import { BRAND, seedBrand, seedFinishedSetup, seedProgram, seedRevenueCat } from "../support/seed";
import { field } from "../support/ui";

// The setup wizards in a real browser. The owner's steps are independent tests: each seeds the
// steps before it and opens its own (the wizard deep-links once the required ones are done).
// The partner's is one journey, since partner, owner and partner hand off in turn.

const OWNER = env.ownerEmail;
const PARTNER_EMAIL = "pat@example.com";
const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

test.describe("owner setup wizard", () => {
  test("a new owner starts in the wizard, which requires the product's name and website", async ({
    db,
    signedIn,
  }) => {
    const owner = await signedIn(OWNER);
    await owner.goto("/admin");
    await expect(owner).toHaveURL(/\/admin\/onboarding/);

    const save = owner.getByRole("button", { name: "Save & continue" });
    await save.click();
    await expect(owner).not.toHaveURL(/step=billing/);

    await field(owner, "Product name").fill(BRAND.name);
    await field(owner, "Website").fill(BRAND.website);
    await field(owner, "About your product").fill("Privacy-first analytics for product teams.");
    await save.click();
    await expect(owner).toHaveURL(/step=billing/);
    expect(await businessNameSetting(db)).toBe(BRAND.name);
  });

  test("billing: each provider offers its default platforms and saves the owner's choice", async ({
    db,
    signedIn,
  }) => {
    await seedBrand(db);
    const owner = await signedIn(OWNER);
    await owner.goto("/admin/onboarding?step=billing");
    const tab = (name: string) =>
      owner.locator("button[aria-pressed]").filter({ hasText: name }).first();
    const platform = (name: "web" | "ios" | "android") =>
      owner.getByTestId(`billing-platform-${name}`);
    for (const name of ["Stripe", "RevenueCat", "Apple App Store", "Google Play"]) {
      await expect(tab(name)).toBeVisible();
    }

    await test.step("Stripe defaults to Web and saves a changed selection", async () => {
      await tab("Stripe").click();
      await expect(platform("web")).toBeChecked();
      await expect(platform("ios")).not.toBeChecked();
      await platform("ios").check();
      await owner.getByTestId("billing-platforms-save-stripe").click();
      await expect.poll(() => providerPlatforms(db, "stripe")).toEqual(["web", "ios"]);
    });

    await test.step("RevenueCat defaults to iOS and Android, and generates its secret", async () => {
      await tab("RevenueCat").click();
      await expect(platform("ios")).toBeChecked();
      await expect(platform("android")).toBeChecked();
      await expect(platform("web")).not.toBeChecked();
      await platform("web").check();
      await platform("android").uncheck();
      await owner.getByTestId("billing-platforms-save-revenuecat").click();
      await expect.poll(() => providerPlatforms(db, "revenuecat")).toEqual(["web", "ios"]);
      await owner.getByRole("button", { name: "Enable & generate webhook secret" }).click();
      await expect.poll(() => providerEnabled(db, "revenuecat")).toBe(true);
    });
  });

  test("billing: the App Store and Google Play save their credentials", async ({
    db,
    signedIn,
  }) => {
    await seedBrand(db);
    const owner = await signedIn(OWNER);
    await owner.goto("/admin/onboarding?step=billing");
    const tab = (name: string) =>
      owner.locator("button[aria-pressed]").filter({ hasText: name }).first();

    await test.step("App Store: the Key ID is read from the uploaded key's file name", async () => {
      await tab("Apple App Store").click();
      await expect(owner.getByTestId("billing-platform-ios")).toBeChecked();
      await expect(owner.getByTestId("billing-platform-android")).not.toBeChecked();
      await owner.getByLabel("4. Your app", { exact: true }).fill("com.acme.ios");
      await owner.getByLabel("2. Upload the .p8 file", { exact: true }).setInputFiles({
        name: "AuthKey_ABCDE12345.p8",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("placeholder-apple-p8-for-onboarding-e2e"),
      });
      await expect(owner.getByText("ABCDE12345").first()).toBeVisible();
      await owner
        .getByLabel("3. Issuer ID", { exact: true })
        .fill("00000000-0000-0000-0000-000000000000");
      await owner.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => providerEnabled(db, "app_store")).toBe(true);
      expect(await providerConfigValue(db, "app_store", "keyId")).toBe("ABCDE12345");
    });

    await test.step("Google Play: Android by default, service account saved", async () => {
      await tab("Google Play").click();
      await expect(owner.getByTestId("billing-platform-android")).toBeChecked();
      await expect(owner.getByTestId("billing-platform-ios")).not.toBeChecked();
      await owner.getByLabel("Android Package Name", { exact: true }).fill("com.acme.android");
      await owner.getByLabel("Google Cloud Service Account JSON", { exact: true }).fill(
        JSON.stringify({
          type: "service_account",
          client_email: "play@acme.iam.gserviceaccount.com",
          private_key: "placeholder-google-private-key",
        }),
      );
      await owner.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => providerEnabled(db, "google_play")).toBe(true);
      await expect(owner.getByText("2 connected", { exact: true })).toBeVisible();
      expect(await enabledProviders(db)).toEqual(["app_store", "google_play"]);
    });
  });

  test("the program step creates the first program", async ({ db, signedIn }) => {
    await seedBrand(db);
    const owner = await signedIn(OWNER);
    await owner.goto("/admin/onboarding?step=program");
    await field(owner, "Name").fill("Acme Partner Program");
    await field(owner, "Landing page URL").fill(BRAND.website);
    await field(owner, "Percent").fill("25");
    await owner.getByRole("button", { name: "Create program & continue" }).click();
    await expect(owner).toHaveURL(/step=install/);
    expect(await firstProgramSlug(db)).toBeTruthy();
  });

  test("the install step confirms the web snippet reports from the site", async ({
    db,
    ownerId,
    signedIn,
  }) => {
    await seedBrand(db);
    await seedProgram(db, ownerId);
    const owner = await signedIn(OWNER);
    await owner.goto("/admin/onboarding?step=install");
    await owner.getByRole("button", { name: "Mobile (iOS & Android)", exact: true }).click();
    await expect(owner.getByText("1. Install the SDK and add the plugin")).toBeVisible();
    await owner.getByRole("button", { name: "Web", exact: true }).click();
    const testLink = await owner.getByRole("link", { name: "Open test page" }).getAttribute("href");
    const checkCode = new URL(testLink ?? "", env.appUrl).searchParams.get("via");
    expect(checkCode).toBeTruthy();

    // Served from the app's origin: a public test domain would be blocked by Chromium's
    // private-network rules when it calls localhost.
    await owner.goto(`/api/health?via=${encodeURIComponent(checkCode ?? "")}`);
    await owner.setContent(`<script async src="/v1/br.js"></script><h1>Install test</h1>`);
    await expect.poll(() => installVerified(db)).toBe(true);

    await owner.goto("/admin/onboarding?step=install");
    await owner.getByRole("button", { name: "Web", exact: true }).click();
    await expect(owner.getByTestId("install-status")).toContainText(
      /Working: the snippet reported/i,
    );
  });

  test("with manual payouts, the launch page says what is still missing and finishes later", async ({
    db,
    ownerId,
    signedIn,
  }) => {
    await seedBrand(db);
    await seedProgram(db, ownerId);
    // An app store connected but no store event yet: launch is not ready.
    await seedRevenueCat(db, ownerId, "rc_e2e_launch_secret_0123456789");
    const owner = await signedIn(OWNER);
    await owner.goto("/admin/onboarding?step=payouts");
    await owner.getByRole("button", { name: "Skip, use manual payouts" }).click();
    await expect(owner).toHaveURL(/step=launch/);
    await expect(
      owner.getByText(/no commission is recorded until every item above is done/),
    ).toBeVisible();
    await expect(owner.getByText(/Store events reach betterrewards/)).toBeVisible();

    await owner.getByRole("button", { name: "Finish later, go to the dashboard" }).click();
    await expect(owner).toHaveURL(/\/admin\/?$/);
    expect(await onboardingCompleted(db)).toBe(true);
    expect(await auditEventCount(db, "onboarding.admin_completed")).toBe(1);
  });
});

test("a partner applies with proof, is approved by the owner and starts sharing", async ({
  db,
  ownerId,
  mail,
  page,
  signedIn,
}) => {
  test.slow();
  await seedFinishedSetup(db);
  await seedProgram(db, ownerId);
  const started = new Date();
  const partner = await signedIn(PARTNER_EMAIL);

  await test.step("partner: profile with proof, then the application", async () => {
    await partner.goto("/portal");
    await expect(partner).toHaveURL(/\/portal\/onboarding/);
    await field(partner, "Your name or brand").fill("Pat Partner");
    await field(partner, "How will you promote?").fill(
      "A weekly newsletter and YouTube channel for SaaS founders and operators.",
    );
    await partner
      .getByRole("textbox", { name: "Channel URL" })
      .first()
      .fill("https://news.example.com/pat");
    await partner.locator('input[type="file"]').first().setInputFiles({
      name: "audience.png",
      mimeType: "image/png",
      buffer: SAMPLE_PNG,
    });
    await expect.poll(() => partnerProofCount(db)).toBe(1);
    await partner.getByRole("button", { name: "Save & continue" }).click();
    await expect(partner).toHaveURL(/step=program/);
    await partner.getByRole("button", { name: "Apply & continue" }).click();
    await expect(partner).toHaveURL(/step=payout/);
    expect(await partnerStatusByEmail(db, PARTNER_EMAIL)).toBe("pending");
  });

  await test.step("owner: approves the application", async () => {
    const owner = await signedIn(OWNER);
    await owner.goto("/admin/partners");
    await owner
      .getByRole("row", { name: new RegExp(PARTNER_EMAIL) })
      .getByRole("button", { name: "Approve", exact: true })
      .click();
    await expect.poll(() => partnerStatusByEmail(db, PARTNER_EMAIL)).toBe("approved");
  });

  await test.step("partner: payout method, then a live link that tracks clicks", async () => {
    await partner.getByLabel("Method", { exact: true }).selectOption("wise");
    await partner.getByLabel(/wise email/i).fill("pat@wise.example.com");
    await partner
      .locator("form", { has: partner.getByLabel("Method", { exact: true }) })
      .getByRole("button", { name: "Save & continue" })
      .click();
    await expect(partner).toHaveURL(/step=share/);
    await expect(
      partner.getByText("You're approved — start sharing!", { exact: true }),
    ).toBeVisible();

    const linkHref = await partner.getByRole("link", { name: "Open my link" }).getAttribute("href");
    const linkCode = new URL(linkHref ?? "", env.appUrl).searchParams.get("via");
    expect(linkCode).toBeTruthy();
    // A visitor (another browser) follows the link to a page with the snippet.
    await page.goto(`/api/health?via=${encodeURIComponent(linkCode ?? "")}`);
    await page.setContent(`<script async src="/v1/br.js"></script><h1>Landing page</h1>`);
    await expect.poll(() => clickCountForPartnerEmail(db, PARTNER_EMAIL)).toBeGreaterThan(0);
    await partner.reload();
    await expect(partner.getByText(/Tracking works/)).toBeVisible({ timeout: 30_000 });
  });

  await test.step("partner: enters the portal and has the approval email", async () => {
    await partner.getByRole("button", { name: "Enter partner portal" }).click();
    await expect(partner).toHaveURL(/\/portal\/?$/);
    expect(await userOnboardingCompleted(db, PARTNER_EMAIL)).toBe(true);
    await mail.waitFor(PARTNER_EMAIL, started, /approved|welcome/i);
  });
});

test("a partner applies on the join page with the profile in the same form", async ({
  db,
  ownerId,
  signedIn,
}) => {
  test.slow();
  await seedFinishedSetup(db);
  await seedProgram(db, ownerId);
  const slug = await firstProgramSlug(db);
  const partner = await signedIn(PARTNER_EMAIL);
  await partner.goto(`/join/${slug}`);

  await field(partner, "Your name or channel").fill("Pat Partner");
  // Manual review needs a channel; without one the form stops here.
  await partner.getByRole("button", { name: "Continue application" }).click();
  await expect(
    partner.getByText("Add at least one social, newsletter, or website channel."),
  ).toBeVisible();

  await partner.getByLabel(/Channel URL/).fill("https://news.example.com/pat");
  await partner.getByRole("button", { name: "Continue application" }).click();

  // The profile went in with the application, so the portal opens on the pending
  // application instead of sending the partner through a separate profile step.
  await expect(partner).toHaveURL(/\/portal\/?(\?|$)/);
  await expect(partner.getByText("Your application is waiting for review.")).toBeVisible();
  expect(await partnerStatusByEmail(db, PARTNER_EMAIL)).toBe("pending");
  await partner.goto("/portal/account");
  await expect(partner.getByLabel("Channel URL").first()).toHaveValue(
    "https://news.example.com/pat",
  );
});
