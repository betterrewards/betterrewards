import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sealSecret } from "~/server/crypto";
import { sellsInApp } from "~/server/billing/connectors";
import type { Database } from "~/server/db/index";
import {
  billingProviderConfigs,
  payeeDetails,
  payouts,
  referralCodes,
  settings,
  users,
} from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { type JobDeps, runNotificationJob } from "~/server/jobs/index";
import { sendNotification } from "~/server/services/notifications";
import {
  bindPayeeDetails,
  decryptPayeeDetails,
  encryptPayeeDetails,
  getPayeeDetails,
  savePayeeDetails,
} from "~/server/services/payees";
import { partnersForUser } from "~/server/services/queries";
import { createTestDatabase } from "../helpers/test-db";
import { applyToProgram } from "~/server/services/partners";
import { createProgramForTest, createPartnerForTest } from "../helpers/factories";

const SECRET = "s".repeat(40);

/** Sealed as before details were bound to their account. */
const legacy = (secret: string, text: string) =>
  sealSecret(secret, "betterrewards:payee-details", text);

describe("payee details encryption", () => {
  it("round-trips and fails closed with another secret", () => {
    const sealed = encryptPayeeDetails(SECRET, "usr_pat", "IBAN DE00 0000 0000 0000 0000 00");
    expect(sealed).not.toContain("IBAN");
    expect(decryptPayeeDetails(SECRET, "usr_pat", sealed)).toBe("IBAN DE00 0000 0000 0000 0000 00");
    // Copied into another account's row, it does not open.
    expect(decryptPayeeDetails(SECRET, "usr_sam", sealed)).toBeNull();
    expect(decryptPayeeDetails("t".repeat(40), "usr_pat", sealed)).toBeNull();
    expect(decryptPayeeDetails(SECRET, "usr_pat", "garbage")).toBeNull();
  });
});

describe("memberships, payee details and notifications", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const sent: EmailMessage[] = [];
  const mailer = { send: async (message: EmailMessage) => void sent.push(message) };
  const program = (name: string, slug: string) =>
    createProgramForTest(db, {
      name,
      slug,
      destinationUrl: "https://www.saas.example.com/",
      webProductIds: [],
    });

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values([
      { id: "usr_owner", email: "owner@example.com", role: "owner" },
      { id: "usr_pat", email: "pat@example.com", role: "partner" },
    ]);
    await program("Pro", "pro");
    await program("Teams", "teams");
  });
  afterAll(async () => {
    await drop?.();
  });

  it("lets one account join several programs, once each", async () => {
    const input = { userId: "usr_pat", email: "pat@example.com", name: "Pat", note: null };
    const pro = await applyToProgram(db, null, { ...input, program: { slug: "pro" } });
    const teams = await applyToProgram(db, null, { ...input, program: { slug: "teams" } });
    expect(pro.id).not.toBe(teams.id);
    expect((await applyToProgram(db, null, { ...input, program: { slug: "pro" } })).id).toBe(
      pro.id,
    );
    const rows = await partnersForUser(db, "usr_pat");
    expect(rows.map((row) => row.program.name)).toEqual(["Pro", "Teams"]);
    await expect(
      createPartnerForTest(db, pro.programId, { name: "Pat", email: "PAT@example.com" }),
    ).rejects.toMatchObject({ code: "duplicate" });
    // A membership the owner (or an applications API) creates later joins the same account.
    const agency = await program("Agency", "agency");
    await createPartnerForTest(db, agency, { name: "Pat", email: "pat@example.com" });
    expect((await partnersForUser(db, "usr_pat")).map((row) => row.program.name)).toEqual([
      "Pro",
      "Teams",
      "Agency",
    ]);
  });

  it("stores payee details encrypted and audits without the details", async () => {
    await savePayeeDetails(db, SECRET, "usr_pat", {
      method: "paypal",
      details: "pat@paypal.example.com",
    });
    const [row] = await db.select().from(payeeDetails).where(eq(payeeDetails.userId, "usr_pat"));
    expect(row?.detailsEncrypted).not.toContain("paypal.example.com");
    expect(await getPayeeDetails(db, SECRET, "usr_pat")).toMatchObject({
      method: "paypal",
      details: "pat@paypal.example.com",
    });
    const audit = await db.execute<{ data: unknown }>(
      "select data from audit_events where type = 'payee_details.updated'",
    );
    expect(JSON.stringify(audit.rows)).not.toContain("paypal.example.com");
  });

  it("binds details sealed before they were bound, and leaves the rest of the row alone", async () => {
    const NEW_SECRET = "n".repeat(40);
    const updatedAt = new Date("2026-01-02T03:04:05.000Z");
    await db.insert(users).values([
      { id: "usr_legacy", email: "legacy@example.com" },
      { id: "usr_lost", email: "lost@example.com" },
    ]);
    const lost = legacy("z".repeat(40), "lost@paypal.example.com");
    await db.insert(payeeDetails).values([
      {
        userId: "usr_legacy",
        method: "paypal",
        detailsEncrypted: legacy(SECRET, "legacy@paypal.example.com"),
        taxEncrypted: legacy(SECRET, JSON.stringify({ taxId: "DE1" })),
        updatedAt,
      },
      { userId: "usr_lost", method: "paypal", detailsEncrypted: lost },
    ]);
    const secrets = [NEW_SECRET, SECRET];
    expect(await bindPayeeDetails(db, secrets)).toBe(1);
    expect(await bindPayeeDetails(db, secrets)).toBe(0);
    // Sealed with the current secret, so the previous one can go.
    expect(await getPayeeDetails(db, NEW_SECRET, "usr_legacy")).toMatchObject({
      details: "legacy@paypal.example.com",
      taxId: "DE1",
      destinationChangedAt: null,
      updatedAt,
    });
    const [row] = await db.select().from(payeeDetails).where(eq(payeeDetails.userId, "usr_lost"));
    expect(row?.detailsEncrypted).toBe(lost);
  });

  it("notes when the money goes to another account, not when the same one is saved again", async () => {
    await db.insert(users).values({ id: "usr_kim", email: "kim@example.com", name: "Kim" });
    const save = (details: string, now: string, legalName?: string) =>
      savePayeeDetails(
        db,
        SECRET,
        "usr_kim",
        { method: "paypal", details, ...(legalName ? { legalName } : {}) },
        { now: new Date(now) },
      );
    const changedAt = async () =>
      (await getPayeeDetails(db, SECRET, "usr_kim"))?.destinationChangedAt?.toISOString() ?? null;

    expect(await save("kim@paypal.example.com", "2026-01-01T00:00:00Z")).toEqual({
      destinationChanged: true,
    });
    expect(await changedAt()).toBeNull();
    expect(await save("kim@paypal.example.com", "2026-01-02T00:00:00Z", "Kim Ltd")).toEqual({
      destinationChanged: false,
    });
    expect(await changedAt()).toBeNull();
    expect(await save("thief@paypal.example.com", "2026-01-03T00:00:00Z")).toEqual({
      destinationChanged: true,
    });
    expect(await changedAt()).toBe("2026-01-03T00:00:00.000Z");

    const deps = { db, mailer, appUrl: "https://rewards.example.com" };
    expect(await sendNotification(deps, { type: "payee_changed", userId: "usr_kim" })).toBe(1);
    expect(sent.at(-1)).toMatchObject({
      to: "kim@example.com",
      subject: "Your payout method was updated",
    });
    expect(sent.at(-1)?.text).toContain("https://rewards.example.com/portal/account");
    // The account itself does not travel by email.
    expect(sent.at(-1)?.text).not.toContain("paypal.example.com");
  });

  it("emails staff about applications and partners about approval and payouts", async () => {
    // Own membership (idempotent), independent of the join-multiple-programs test.
    await applyToProgram(db, null, {
      userId: "usr_pat",
      email: "pat@example.com",
      name: "Pat",
      note: null,
      program: { slug: "pro" },
    });
    const [pro] = await partnersForUser(db, "usr_pat");
    if (!pro) throw new Error("membership");
    const deps = { db, mailer, appUrl: "https://rewards.example.com" };
    expect(await sellsInApp(db, null)).toBe(false);

    // A second member of staff whose mail server is down: only they are tried again.
    await db
      .insert(users)
      .values({ id: "usr_admin2", email: "admin2@example.com", name: "Al", role: "admin" });
    let down = true;
    const queued: object[] = [];
    const reached: string[] = [];
    const jobDeps = {
      ...deps,
      authSecret: SECRET,
      jobs: { send: async (_name: string, data: object) => void queued.push(data) },
      mailer: {
        send: async ({ to }: { to: string }) => {
          if (down && to === "admin2@example.com") throw new Error("mail server down");
          reached.push(to);
        },
      },
    } as unknown as JobDeps;
    const applied = { type: "partner_applied", partnerId: pro.partner.id };
    expect(await runNotificationJob(jobDeps, applied)).toEqual({ missed: 1 });
    expect(queued).toEqual([{ ...applied, only: ["admin2@example.com"] }]);
    // Reaching nobody fails the job, which pg-boss then retries.
    await expect(runNotificationJob(jobDeps, queued[0])).rejects.toThrow("mail server down");
    down = false;
    expect(await runNotificationJob(jobDeps, queued[0])).toEqual({ sent: 1 });
    expect(reached).toEqual(["owner@example.com", "admin2@example.com"]);
    await db.delete(users).where(eq(users.id, "usr_admin2"));

    expect(
      await sendNotification(deps, { type: "partner_applied", partnerId: pro.partner.id }),
    ).toBe(1);
    expect(sent.at(-1)).toMatchObject({
      to: "owner@example.com",
      subject: "New partner application: Pat",
    });
    // Not approved yet: no welcome email.
    expect(
      await sendNotification(deps, { type: "partner_approved", partnerId: pro.partner.id }),
    ).toBe(0);

    await db.execute(`update partners set status = 'approved' where id = '${pro.partner.id}'`);
    await db
      .insert(referralCodes)
      .values({ id: "cod_pat", partnerId: pro.partner.id, code: "pat-pro" });
    expect(
      await sendNotification(deps, { type: "partner_approved", partnerId: pro.partner.id }),
    ).toBe(1);
    expect(sent.at(-1)).toMatchObject({ to: "pat@example.com", subject: "Welcome to Pro" });
    // The welcome email opens the links page: the link, code and caption to post.
    expect(sent.at(-1)?.text).toContain(`/portal/links?program=${pro.program.id}`);
    // Nothing is sold in an app, so there is nowhere to type the partner's own code.
    expect(sent.at(-1)?.text).toContain("?via=pat-pro");
    expect(sent.at(-1)?.text).not.toContain("Your referral code");

    await db.insert(billingProviderConfigs).values({
      provider: "revenuecat",
      enabled: true,
      mode: "live",
    });
    await sendNotification(
      { ...deps, sellsInApp: () => sellsInApp(db, null) },
      { type: "partner_approved", partnerId: pro.partner.id },
    );
    expect(sent.at(-1)?.text).toContain("Your referral code: pat-pro");

    await db.execute("insert into payout_batches (id) values ('pob_1')");
    await db.insert(payouts).values({
      id: "pay_1",
      batchId: "pob_1",
      partnerId: pro.partner.id,
      currency: "usd",
      amount: 1_234,
      status: "paid",
      reference: "ref-1",
    });
    expect(await sendNotification(deps, { type: "payout_paid", payoutId: "pay_1" })).toBe(1);
    expect(sent.at(-1)).toMatchObject({ subject: "Payout sent: $12.34" });
    expect(sent.at(-1)?.text).toContain("ref-1");
    await expect(sendNotification(deps, { type: "unknown" })).rejects.toThrow(/Invalid/);
  });

  it("sends every email under the company's name and logo once the owner has set them", async () => {
    const deps = { db, mailer, appUrl: "https://rewards.podwise.example.com" };
    const brand = {
      businessName: "Podwise",
      logoUrl: "https://podwise.example.com/logo.png",
      websiteUrl: "https://podwise.example.com",
    };
    await db
      .insert(settings)
      .values(brand)
      .onConflictDoUpdate({ target: [settings.tenantId, settings.id], set: brand });
    await applyToProgram(db, null, {
      userId: "usr_pat",
      email: "pat@example.com",
      name: "Pat",
      note: null,
      program: { slug: "pro" },
    });
    const [membership] = await partnersForUser(db, "usr_pat");
    if (!membership) throw new Error("membership");
    await db.execute("insert into payout_batches (id) values ('pob_brand')");
    await db.insert(payouts).values({
      id: "pay_brand",
      batchId: "pob_brand",
      partnerId: membership.partner.id,
      currency: "usd",
      amount: 500,
      status: "paid",
      reference: "ref-brand",
    });
    expect(await sendNotification(deps, { type: "payout_paid", payoutId: "pay_brand" })).toBe(1);
    const email = sent.at(-1);
    expect(email?.senderName).toBe("Podwise");
    expect(email?.html).toContain('<img src="https://podwise.example.com/logo.png"');
    expect(email?.text).toMatch(/--\nPodwise\nhttps:\/\/podwise\.example\.com$/);
  });
});
