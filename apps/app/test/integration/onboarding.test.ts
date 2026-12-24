import { CLICK_ENV } from "../helpers/clicks";
import { referralMetadata } from "@betterrewards/sdk";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  billingProviderConfigs,
  billingEvents,
  commissionEntries,
  partnerProfiles,
  partnerProofFiles,
  partners,
  payoutProviderConfigs,
  programs,
  referralCodes,
  referrals,
  settings,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { deleteAccount, exportAccountData } from "~/server/services/account";
import { getBrandLogo, uploadBrandLogo } from "~/server/services/branding";
import {
  installCheckClickId,
  recordAttributionCheck,
  recordInstallCheck,
} from "~/server/services/install";
import { approveDueEntries } from "~/server/services/ledger";
import {
  completeAdminOnboarding,
  completePartnerOnboarding,
  deletePartnerProofFile,
  detectAllowedProofMime,
  getAdminOnboardingStatus,
  getPartnerOnboardingStatus,
  getPartnerProfile,
  getPartnerProofFile,
  savePartnerProfile,
  uploadPartnerProofFile,
} from "~/server/services/onboarding";
import { applyToProgram, setPartnerStatus } from "~/server/services/partners";
import { savePayeeDetails } from "~/server/services/payees";
import { createPayoutBatch, markPayoutPaid, payoutPreview } from "~/server/services/payouts";
import { portalOverview } from "~/server/services/queries";
import { writeStripePermissions } from "~/server/billing/providers/stripe/credentials";
import { ingestStripeWebhook } from "~/server/billing/providers/stripe/ingest";
import { processStripeEvent } from "~/server/billing/providers/stripe/process";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import {
  FakeStripeGateway,
  invoicePaid,
  signedRequest,
  stripe,
  stripeEvent,
  TEST_WEBHOOK_SECRET,
} from "../fixtures/stripe";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const SECRET = "o".repeat(32);
const NOW = new Date("2026-06-10T08:00:00.000Z");

// Minimal valid 1x1 PNG header bytes (16 bytes).
const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const SAMPLE_PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const FAKE_HTML = new TextEncoder().encode("<html><script>alert(1)</script></html>");

describe("proof file magic-byte detection", () => {
  it("accepts PDF/PNG/JPEG/WebP and rejects HTML or truncated bytes", () => {
    expect(detectAllowedProofMime(SAMPLE_PNG)).toBe("image/png");
    expect(detectAllowedProofMime(SAMPLE_PDF)).toBe("application/pdf");
    expect(detectAllowedProofMime(FAKE_HTML)).toBeNull();
    expect(detectAllowedProofMime(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("product and partner onboarding flows", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programSlug: string;

  // Fresh empty state per test: these journeys mutate singleton settings, programs and
  // billing configs, so sharing rows would make them order-dependent. One database is
  // cloned once for the file and truncated back to the post-migration state per test.
  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await db
      .insert(users)
      .values({ id: "usr_owner", email: "owner@acme.test", name: "Owner", role: "owner" });
  });

  afterAll(async () => {
    await drop?.();
  });

  it("keeps an uploaded logo byte for byte", async () => {
    await uploadBrandLogo(db, {
      appUrl: "https://rewards.acme.test",
      actorUserId: "usr_owner",
      mimeType: "image/png",
      bytes: SAMPLE_PNG,
    });
    const logo = await getBrandLogo(db);
    expect(new Uint8Array(logo?.data ?? [])).toEqual(SAMPLE_PNG);
  });

  /** Brand + first program + completed admin onboarding, as the blocks-completing test leaves it. */
  async function seedBrandAndProgram() {
    await db.update(settings).set({
      businessName: "Acme SaaS",
      websiteUrl: "https://acme.example.com",
    });
    const programId = await createProgramForTest(db, {
      name: "Acme Partners",
      destinationUrl: "https://acme.example.com",
      duration: { kind: "fixed_months", months: 12 },
      holdDays: 14,
      webProductIds: [],
    });
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    programSlug = program?.slug ?? "";
    await completeAdminOnboarding(db, "usr_owner");
  }

  it("blocks completing product onboarding until brand and first program are configured", async () => {
    const initial = await getAdminOnboardingStatus(db);
    expect(initial).toMatchObject({
      needsOnboarding: true,
      brandDone: false,
      programDone: false,
      requiredComplete: false,
    });
    await expect(completeAdminOnboarding(db, "usr_owner")).rejects.toMatchObject({
      code: "onboarding_incomplete",
    });

    await db.update(settings).set({
      businessName: "Acme SaaS",
      websiteUrl: "https://acme.example.com",
    });
    const afterBrand = await getAdminOnboardingStatus(db);
    expect(afterBrand).toMatchObject({
      needsOnboarding: true,
      brandDone: true,
      programDone: false,
      requiredComplete: false,
    });
    await expect(completeAdminOnboarding(db, "usr_owner")).rejects.toMatchObject({
      code: "onboarding_incomplete",
    });

    const programId = await createProgramForTest(db, {
      name: "Acme Partners",
      destinationUrl: "https://acme.example.com",
      duration: { kind: "fixed_months", months: 12 },
      holdDays: 14,
      webProductIds: [],
    });
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    programSlug = program?.slug ?? "";

    const ready = await getAdminOnboardingStatus(db);
    expect(ready).toMatchObject({
      brandDone: true,
      programDone: true,
      requiredComplete: true,
    });

    // Leaving the wizard is allowed, but the instance is not launch-ready: without any billing
    // provider connected a partner's link earns nothing.
    expect(ready).toMatchObject({
      billingProviders: {
        stripe: false,
        app_store: false,
        google_play: false,
        revenuecat: false,
      },
      billingDone: false,
      installDone: false,
      attributionDone: false,
      launchReady: false,
    });

    // Mobile-only billing (App Store or Google Play) needs no Stripe or web snippet, but a saved
    // config alone is not "ready": a store event must arrive and one purchase must carry a
    // click (the wizard's test code), or partners would be told their links work when not.
    await db.insert(billingProviderConfigs).values({
      provider: "app_store",
      enabled: true,
      mode: "sandbox",
      config: { bundleId: "com.acme.ios" },
    });
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      billingProviders: {
        stripe: false,
        app_store: true,
        google_play: false,
        revenuecat: false,
      },
      billingDone: true,
      mobileEventsDone: false,
      launchReady: false,
    });
    await db.insert(billingEvents).values({
      id: "apple:test-event",
      provider: "app_store",
      eventType: "TEST",
      environment: "Sandbox",
      status: "processed",
    });
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      mobileEventsDone: true,
      attributionDone: false,
      launchReady: false,
    });
    await recordAttributionCheck(db, NOW);
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      mobileEventsDone: true,
      attributionDone: true,
      launchReady: true,
    });
    await db.insert(billingProviderConfigs).values({
      provider: "google_play",
      enabled: true,
      mode: "sandbox",
      config: { packageName: "com.acme.android" },
    });
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      billingProviders: {
        app_store: true,
        google_play: true,
      },
      billingDone: true,
      launchReady: true,
    });
    await db.delete(billingProviderConfigs);
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      billingProviders: {
        app_store: false,
        google_play: false,
        revenuecat: false,
      },
      billingDone: false,
      launchReady: false,
    });

    // RevenueCat alone also counts as mobile billing; the events and test purchase above
    // still stand, so it is launch-ready too.
    await db.insert(billingProviderConfigs).values({
      provider: "revenuecat",
      enabled: true,
      mode: "sandbox",
      config: { webhookSecret: "rc_test_secret" },
    });
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      billingProviders: {
        stripe: false,
        revenuecat: true,
      },
      billingDone: true,
      launchReady: true,
    });
    await db.delete(billingProviderConfigs);
    await db.delete(billingEvents);
    await db.update(settings).set({ attributionVerifiedAt: null });

    await completeAdminOnboarding(db, "usr_owner");
    const done = await getAdminOnboardingStatus(db);
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.needsOnboarding).toBe(false);
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "onboarding.admin_completed"));
    expect(audits).toHaveLength(1);
  });

  it("treats Stripe as connected once the key works and an event arrived (no endpoint probe needed)", async () => {
    await writeStripePermissions(db, { keyValid: true, webhookVerified: false });
    expect((await getAdminOnboardingStatus(db)).billingProviders.stripe).toBe(false);

    const event = stripeEvent(
      "customer.subscription.updated",
      { id: "sub_probe", object: "subscription", customer: "cus_probe", status: "active" },
      NOW,
    );
    const res = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs: { send: async () => "job" },
    });
    expect(res.status).toBe(200);
    expect((await getAdminOnboardingStatus(db)).billingProviders.stripe).toBe(true);
  });

  it("does not count a webhook event as a connected API key", async () => {
    await writeStripePermissions(db, null, null);
    expect((await getAdminOnboardingStatus(db)).billingProviders.stripe).toBe(false);
    await writeStripePermissions(db, { keyValid: true, webhookVerified: false });
  });

  it("proves checkout passes the click to Stripe with the install check's test click", async () => {
    await seedBrandAndProgram();
    await writeStripePermissions(db, { keyValid: true, webhookVerified: false });
    const gateway = new FakeStripeGateway();
    const sent: string[] = [];
    const jobs: JobSender = {
      send: async (_name, data) => {
        sent.push((data as { eventId: string }).eventId);
        return "job";
      },
    };
    const testClick = installCheckClickId(SECRET);
    expect(testClick).toMatch(/^clk_[0-9a-f]{32}$/);

    // The owner opens the test page, then pays on their own site in the same browser: their
    // checkout tags the Stripe customer with the click id from the snippet's cookie.
    gateway.customerMetadata.set("cus_owner_test", referralMetadata(testClick));
    gateway.invoicePaymentIntents.set("in_owner_test", "pi_owner_test");
    const paidAt = NOW;
    const event = stripeEvent(
      "invoice.paid",
      invoicePaid({
        id: "in_owner_test",
        customer: "cus_owner_test",
        subscription: "sub_owner_test",
        amount: 100,
        product: "prod_any",
        paidAt,
        billingReason: "subscription_create",
      }),
      paidAt,
    );
    await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs,
    });
    const outcome = await processStripeEvent(
      { db, gateway, now: () => paidAt, env: { AUTH_SECRET: SECRET } },
      sent.at(-1) ?? "",
    );

    // Recorded as proof, credited to nobody.
    expect(outcome).toMatchObject({ result: "unattributed", reason: "install_check" });
    expect(await db.$count(referrals, eq(referrals.customerKey, "cus_owner_test"))).toBe(0);
    const [config] = await db.select().from(settings);
    expect(config?.attributionVerifiedAt).toBeInstanceOf(Date);

    // Whoever reads the Admin API (a directory, say) hears that sales can be tracked now, once.
    const told = () =>
      db.$count(webhookDeliveries, sql`${webhookDeliveries.payload}->>'type' = 'instance.updated'`);
    await db.insert(webhookEndpoints).values({
      id: "whe_directory",
      url: "https://directory.example.com/changes",
      eventTypes: ["instance.updated"],
    });
    await recordInstallCheck(db, "https://acme.example.com", paidAt);
    expect(await told()).toBe(1);
    await recordInstallCheck(db, "https://acme.example.com", new Date(paidAt.getTime() + 60_000));
    expect(await told()).toBe(1);
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      billingProviders: { stripe: true },
      // A key of Stripe's test mode: ready to try out, not to sell.
      billingLive: false,
      installDone: true,
      attributionDone: true,
      payoutsDone: false,
      launchReady: true,
    });

    // Connecting a payout API channel marks the optional payouts step done without affecting
    // launch readiness.
    await db.insert(payoutProviderConfigs).values({
      provider: "paypal",
      enabled: true,
      mode: "sandbox",
      secretsEncrypted: "enc_test",
    });
    expect(await getAdminOnboardingStatus(db)).toMatchObject({
      payoutsDone: true,
      launchReady: true,
    });
    await db.delete(payoutProviderConfigs);
  });

  it("does not ask for a profile the owner's review no longer needs", async () => {
    await seedBrandAndProgram();
    const [program] = await db.select().from(programs);
    const programId = program?.id ?? "";
    const statusOf = async (
      email: string,
      partner: { status: "pending" | "approved"; source: string | null },
    ) => {
      const userId = `usr_${email.split("@")[0]}`;
      await seedUser(db, { id: userId, email, name: "Pat", role: "partner" });
      const partnerId = await createPartnerForTest(db, programId, { email, approve: false });
      await db
        .update(partners)
        .set({ userId, status: partner.status, source: partner.source })
        .where(eq(partners.id, partnerId));
      return getPartnerOnboardingStatus(db, SECRET, userId);
    };

    // Applied on the join page, still pending: the owner reviews the profile.
    expect(await statusOf("join@example.com", { status: "pending", source: null })).toMatchObject({
      reviewRequired: true,
      profileDone: false,
      requiredComplete: false,
    });
    // Sent by a directory through the Admin API: its facts come with the application.
    expect(
      await statusOf("directory@example.com", {
        status: "pending",
        source: "betterrewards.network",
      }),
    ).toMatchObject({ profileDone: true, programDone: true, requiredComplete: true });
    // Already approved: the review is over.
    expect(
      await statusOf("approved@example.com", { status: "approved", source: null }),
    ).toMatchObject({ profileDone: true, requiredComplete: true, payoutDone: false });
  });

  it("requires profile, proof and a program under manual review; the payout method is optional", async () => {
    await seedBrandAndProgram();
    await seedUser(db, {
      id: "usr_creator",
      email: "creator@example.com",
      name: "",
      role: "partner",
    });

    const step0 = await getPartnerOnboardingStatus(db, SECRET, "usr_creator");
    expect(step0).toMatchObject({
      needsOnboarding: true,
      profileDone: false,
      programDone: false,
      payoutDone: false,
      requiredComplete: false,
    });
    await expect(completePartnerOnboarding(db, SECRET, "usr_creator")).rejects.toMatchObject({
      code: "onboarding_incomplete",
    });

    // Rejects spoofed HTML disguised as PNG.
    await expect(
      uploadPartnerProofFile(db, "usr_creator", {
        fileName: "evil.png",
        mimeType: "image/png",
        bytes: FAKE_HTML,
      }),
    ).rejects.toMatchObject({ code: "unsupported_file_type" });

    // The owner asks for proof: channels & bio WITHOUT proof -> still incomplete!
    await db.update(settings).set({ requirePartnerProof: true });
    await savePartnerProfile(db, "usr_creator", {
      displayName: "Creator Jane",
      bio: "Weekly SaaS newsletter and YouTube reviews for developers.",
      websiteUrl: "https://jane.dev",
      audienceSize: "10k_50k",
      channels: [
        { kind: "youtube", url: "https://youtube.com/@janedev", followers: "18k subs" },
        { kind: "newsletter", url: "https://jane.substack.com", followers: "9k readers" },
      ],
      proofLinks: [],
    });
    const withoutProof = await getPartnerOnboardingStatus(db, SECRET, "usr_creator");
    expect(withoutProof).toMatchObject({
      reviewRequired: true,
      requireProof: true,
      profileDone: false,
    });

    // Without the proof setting, a name and one channel are enough (the bio is optional).
    await db.update(settings).set({ requirePartnerProof: false });
    expect(await getPartnerOnboardingStatus(db, SECRET, "usr_creator")).toMatchObject({
      requireProof: false,
      profileDone: true,
    });
    await db.update(settings).set({ requirePartnerProof: true });

    // Manual review needs at least one channel.
    await expect(
      savePartnerProfile(db, "usr_creator", {
        displayName: "Creator Jane",
        bio: "",
        channels: [],
        proofLinks: [],
      }),
    ).rejects.toMatchObject({ code: "channel_required" });

    // Upload a real PNG analytics screenshot -> Step 1 becomes complete!
    const uploaded = await uploadPartnerProofFile(db, "usr_creator", {
      fileName: "youtube-studio.png",
      mimeType: "image/png",
      bytes: SAMPLE_PNG,
    });
    expect(uploaded.fileName).toBe("youtube-studio.png");
    const stored = await getPartnerProofFile(db, uploaded.id);
    expect(new Uint8Array(stored?.data ?? [])).toEqual(SAMPLE_PNG);

    const afterProfile = await getPartnerOnboardingStatus(db, SECRET, "usr_creator");
    expect(afterProfile).toMatchObject({
      profileDone: true,
      programDone: false,
      payoutDone: false,
      requiredComplete: false,
    });

    // Apply to program -> done. The payout method can wait until the first payout.
    await applyToProgram(db, null, {
      userId: "usr_creator",
      email: "creator@example.com",
      program: { slug: programSlug },
      name: "Creator Jane",
      note: "Planning a dedicated review video",
    });
    const afterProgram = await getPartnerOnboardingStatus(db, SECRET, "usr_creator");
    expect(afterProgram).toMatchObject({
      profileDone: true,
      programDone: true,
      payoutDone: false,
      requiredComplete: true,
      // Partner stays in onboarding until they finish Step 3/4 (payout method & confirmation).
      needsOnboarding: true,
    });

    // Adding the payout method later is still tracked.
    await savePayeeDetails(db, SECRET, "usr_creator", {
      method: "wise",
      details: "jane@wise.example.com",
    });
    const ready = await getPartnerOnboardingStatus(db, SECRET, "usr_creator");
    expect(ready).toMatchObject({
      profileDone: true,
      programDone: true,
      payoutDone: true,
      requiredComplete: true,
    });

    await completePartnerOnboarding(db, SECRET, "usr_creator");
    const done = await getPartnerOnboardingStatus(db, SECRET, "usr_creator");
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.needsOnboarding).toBe(false);

    // Profile & proof metadata are exported cleanly and cascade-deleted on account deletion.
    const exported = await exportAccountData(db, SECRET, "usr_creator");
    expect(exported.profile?.channels).toHaveLength(2);
    expect(exported.profile?.proofFiles).toHaveLength(1);
    expect(exported.profile?.proofFiles[0]?.id).toBe(uploaded.id);

    // Proof file deletion works for owner, and account deletion wipes profile & files.
    const extraPdf = await uploadPartnerProofFile(db, "usr_creator", {
      fileName: "media-kit.pdf",
      mimeType: "application/pdf",
      bytes: SAMPLE_PDF,
    });
    expect(await deletePartnerProofFile(db, "usr_creator", extraPdf.id)).toBe(true);
    expect((await getPartnerProfile(db, "usr_creator"))?.proofFiles).toHaveLength(1);

    await deleteAccount(db, null, "usr_creator");
    expect(
      await db.select().from(partnerProfiles).where(eq(partnerProfiles.userId, "usr_creator")),
    ).toHaveLength(0);
    expect(
      await db.select().from(partnerProofFiles).where(eq(partnerProofFiles.userId, "usr_creator")),
    ).toHaveLength(0);
  });

  it("earns real commission and completes payout right after Product + Partner onboarding", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    // Clicks are stamped with the wall clock on insert; this flow runs on real now.
    const now = new Date();
    const gateway = new FakeStripeGateway();
    const sent: { name: string; data: { eventId: string } }[] = [];
    const jobs: JobSender = {
      send: async (name, data) => {
        sent.push({ name, data: data as { eventId: string } });
        return "job";
      },
    };

    await seedBrandAndProgram();
    // Product finishes install verification step as well.
    await recordInstallCheck(db, "https://acme.example.com", now);
    const adminStatus = await getAdminOnboardingStatus(db);
    expect(adminStatus).toMatchObject({
      needsOnboarding: false,
      brandDone: true,
      programDone: true,
      installDone: true,
    });

    // --- Path A: Manual approval flow (default) ---
    await seedUser(db, {
      id: "usr_earner",
      email: "earner@example.com",
      name: "",
      role: "partner",
    });

    // Step 1: Profile + social/newsletter channels + uploaded proof screenshot.
    await savePartnerProfile(db, "usr_earner", {
      displayName: "Alex Tech",
      bio: "Deep-dive SaaS reviews on YouTube and a weekly developer newsletter.",
      websiteUrl: "https://alextech.dev",
      audienceSize: "10k_50k",
      channels: [
        { kind: "youtube", url: "https://youtube.com/@alextech", followers: "32k subs" },
        { kind: "newsletter", url: "https://alextech.substack.com", followers: "14k readers" },
      ],
      proofLinks: [{ label: "Media Kit", url: "https://alextech.dev/media-kit" }],
    });
    const proof = await uploadPartnerProofFile(db, "usr_earner", {
      fileName: "analytics-q4.png",
      mimeType: "image/png",
      bytes: SAMPLE_PNG,
    });

    // Step 2: Apply to the product's program with a custom referral code.
    const membership = await applyToProgram(db, null, {
      userId: "usr_earner",
      email: "earner@example.com",
      program: { slug: programSlug },
      name: "Alex Tech",
      note: "Featured in Friday newsletter",
      customCode: "ALEX20",
    });
    expect(membership.status).toBe("pending");

    // Step 3: Set payout method (required before completing onboarding).
    await savePayeeDetails(db, SECRET, "usr_earner", {
      method: "paypal",
      details: "alex@paypal.example.com",
      legalName: "Alex Tech LLC",
    });

    // Step 4: Finish partner onboarding.
    await completePartnerOnboarding(db, SECRET, "usr_earner", now);
    expect((await getPartnerOnboardingStatus(db, SECRET, "usr_earner", now)).needsOnboarding).toBe(
      false,
    );

    // Before approval, the code is NOT active yet.
    expect(await findActiveCode(db, "alex20")).toBeNull();

    // Product Owner reviews submitted profile & proof file, then approves.
    const reviewedProfile = await getPartnerProfile(db, "usr_earner");
    expect(reviewedProfile?.channels).toHaveLength(2);
    expect(reviewedProfile?.proofFiles[0]?.id).toBe(proof.id);
    const storedFile = await getPartnerProofFile(db, proof.id);
    expect(storedFile?.mimeType).toBe("image/png");

    await setPartnerStatus(db, null, membership.id, "approved", "usr_owner");

    // Partner immediately has their live referral code (`alex20`).
    const [codeRow] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, membership.id));
    expect(codeRow?.code).toBe("alex20");

    // Buyer visits `https://acme.example.com/?via=alex20` -> snippet calls `/api/track/click`.
    const activeCode = await findActiveCode(db, "alex20");
    expect(activeCode).not.toBeNull();
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: activeCode!,
        source: "snippet",
        landingUrl: "https://acme.example.com/?via=alex20",
        referrer: "https://youtube.com/@alextech",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130",
      },
    );
    expect(clickId).toMatch(/^clk_[0-9a-f]{32}$/);

    // Buyer signs up & pays $100.00 via Stripe with `betterrewards_referral`.
    gateway.customerMetadata.set("cus_buyer_1", referralMetadata(clickId));
    gateway.invoicePaymentIntents.set("in_buyer_1", "pi_buyer_1");
    const paidAt = new Date(now.getTime() + 60_000);
    const event = stripeEvent(
      "invoice.paid",
      invoicePaid({
        id: "in_buyer_1",
        customer: "cus_buyer_1",
        subscription: "sub_buyer_1",
        amount: 10_000, // $100.00
        product: "prod_any",
        paidAt,
        billingReason: "subscription_create",
      }),
      paidAt,
    );
    const ingestRes = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs,
    });
    expect(ingestRes.status).toBe(200);
    const outcome = await processStripeEvent(
      { db, gateway, now: () => paidAt, env: CLICK_ENV },
      sent.at(-1)?.data.eventId ?? "",
    );
    expect(outcome).toMatchObject({ result: "earned", amount: 2_000, decision: "new_click" });

    // Partner sees the click, referral, and $20.00 pending commission in their portal.
    const [refRow] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.partnerId, membership.id));
    expect(refRow?.customerKey).toBe("cus_buyer_1");
    const overviewPending = await portalOverview(
      db,
      membership.id,
      new Date(paidAt.getTime() + 1000),
    );
    expect(overviewPending.clicks).toBe(1);
    expect(overviewPending.referrals).toBe(1);
    expect(overviewPending.earned30).toEqual({ currency: "usd", amount: 2_000, unconverted: [] });
    expect(overviewPending.balances).toEqual([
      { currency: "usd", pending: 2_000, approved: 0, paid: 0 },
    ]);

    // After the 14-day hold period, commission approves and the partner (who added a payout
    // method during onboarding) is ready for payout.
    const afterHold = new Date(paidAt.getTime() + 15 * DAY);
    await approveDueEntries(db, afterHold);
    const preview = await payoutPreview(db);
    expect(preview.missingMethod.map((row) => row.partnerId)).not.toContain(membership.id);
    expect(preview.ready.map((row) => row.partnerId)).toContain(membership.id);

    const batchId = await createPayoutBatch(db, { actorUserId: "usr_owner", now: afterHold });
    expect(batchId).toBeTruthy();
    const overviewReady = await portalOverview(db, membership.id, afterHold);
    const payoutId = overviewReady.payouts[0]?.id ?? "";
    expect(payoutId).toBeTruthy();
    await markPayoutPaid(db, payoutId, {
      reference: "PAYPAL-TX-001",
      actorUserId: "usr_owner",
      now: afterHold,
    });

    const overviewPaid = await portalOverview(db, membership.id, afterHold);
    expect(overviewPaid.balances).toEqual([
      { currency: "usd", pending: 0, approved: 0, paid: 2_000 },
    ]);
    expect(overviewPaid.payouts[0]).toMatchObject({
      status: "paid",
      amount: 2_000,
      reference: "PAYPAL-TX-001",
    });

    // --- Path B: Auto-approve enabled -> a name is enough, no proof or payout up front ---
    await db.update(settings).set({ autoApprovePartners: true });
    await seedUser(db, { id: "usr_auto", email: "auto@example.com", name: "", role: "partner" });
    await savePartnerProfile(db, "usr_auto", {
      displayName: "Auto Creator",
      bio: "",
      channels: [],
      proofLinks: [],
    });
    expect(await getPartnerOnboardingStatus(db, SECRET, "usr_auto")).toMatchObject({
      reviewRequired: false,
      profileDone: true,
      programDone: false,
    });
    const autoMember = await applyToProgram(db, null, {
      userId: "usr_auto",
      email: "auto@example.com",
      program: { slug: programSlug },
      name: "Auto Creator",
      note: null,
      customCode: "AUTO20",
    });
    expect(autoMember.status).toBe("approved");
    await completePartnerOnboarding(db, SECRET, "usr_auto", afterHold);

    // Referral link works immediately with zero admin intervention!
    const autoCode = await findActiveCode(db, "auto20");
    expect(autoCode).not.toBeNull();
    const autoClick = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: autoCode!,
        source: "snippet",
        landingUrl: "https://acme.example.com/?via=auto20",
        userAgent: "Mozilla/5.0 Chrome/130",
      },
    );
    gateway.customerMetadata.set("cus_buyer_2", referralMetadata(autoClick));
    gateway.invoicePaymentIntents.set("in_buyer_2", "pi_buyer_2");
    const autoEvent = stripeEvent(
      "invoice.paid",
      invoicePaid({
        id: "in_buyer_2",
        customer: "cus_buyer_2",
        subscription: "sub_buyer_2",
        amount: 5_000, // $50.00
        product: "prod_any",
        paidAt: afterHold,
        billingReason: "subscription_create",
      }),
      afterHold,
    );
    const autoIngest = await ingestStripeWebhook({
      request: signedRequest(autoEvent),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs,
    });
    expect(autoIngest.status).toBe(200);
    const autoOutcome = await processStripeEvent(
      { db, gateway, now: () => afterHold, env: CLICK_ENV },
      sent.at(-1)?.data.eventId ?? "",
    );
    expect(autoOutcome).toMatchObject({ result: "earned", amount: 1_000, decision: "new_click" });
    expect(await db.$count(commissionEntries, eq(commissionEntries.partnerId, autoMember.id))).toBe(
      1,
    );
    await db.update(settings).set({ autoApprovePartners: false });
  });

  it("guides an auto-approved join-page partner through payout & link test before finishing onboarding", async () => {
    await seedBrandAndProgram();
    await db.update(settings).set({ autoApprovePartners: true });
    await seedUser(db, {
      id: "usr_joiner",
      email: "joiner@example.com",
      name: "",
      role: "partner",
    });
    const before = await getPartnerOnboardingStatus(db, SECRET, "usr_joiner");
    expect(before).toMatchObject({ profileDone: false, needsOnboarding: true });

    // The join page's form asks for a name; profile & program steps are done, while the wizard
    // still opens at Step 3/4 (payout method + live link test) until they finish onboarding.
    const member = await applyToProgram(db, null, {
      userId: "usr_joiner",
      email: "joiner@example.com",
      program: { slug: programSlug },
      name: "Sam Builds",
      note: null,
    });
    expect(member.status).toBe("approved");
    expect(await getPartnerOnboardingStatus(db, SECRET, "usr_joiner")).toMatchObject({
      profileDone: true,
      programDone: true,
      payoutDone: false,
      requiredComplete: true,
      needsOnboarding: true,
    });

    await completePartnerOnboarding(db, SECRET, "usr_joiner");
    expect((await getPartnerOnboardingStatus(db, SECRET, "usr_joiner")).needsOnboarding).toBe(
      false,
    );
    await db.update(settings).set({ autoApprovePartners: false });
  });
});
