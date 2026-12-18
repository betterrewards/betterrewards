import {
  formatMinorUnits,
  parseMajorUnits,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  programs,
  settings,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import { writeStripePermissions } from "~/server/billing/providers/stripe/credentials";
import { getAdminOnboardingStatus } from "~/server/services/onboarding";
import { listPartners } from "~/server/services/queries";
import { endpointSecret, sendTestWebhook } from "~/server/services/webhooks";
import { createTestDatabase } from "../helpers/test-db";
import { applyToProgram, setPartnerStatus } from "~/server/services/partners";
import { createProgramForTest, createPartnerForTest } from "../helpers/factories";

const SECRET = "s".repeat(32);

describe("flat override major/minor unit conversion", () => {
  it("converts major units to minor units and back consistently", () => {
    expect(parseMajorUnits("10.50", "usd")).toBe(1050);
    expect(formatMinorUnits(1050, "usd")).toBe("10.50");
    expect(parseMajorUnits("500", "jpy")).toBe(500);
    expect(formatMinorUnits(500, "jpy")).toBe("500");
  });
});

describe("standalone UX fixes", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programA: string;
  let programB: string;
  let slugA: string;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db
      .insert(users)
      .values({ id: "usr_owner", email: "owner@example.com", name: "Owner", role: "owner" });
    await db.update(settings).set({ businessName: "Acme" });
    programA = await createProgramForTest(db, {
      name: "Core Program",
      destinationUrl: "https://acme.example.com",
      holdDays: 14,
      webProductIds: [],
    });
    programB = await createProgramForTest(db, {
      name: "Enterprise Program",
      destinationUrl: "https://acme.example.com/enterprise",
      rate: { type: "flat", amount: 5000, currency: "usd" },
      duration: { kind: "first_payment" },
      attributionWindowDays: 60,
      webProductIds: [],
    });
    const [row] = await db.select().from(programs).where(eq(programs.id, programA));
    slugA = row?.slug ?? "";
  });

  afterAll(async () => {
    await drop();
  });

  it("lets a rejected applicant reapply and resets status and reason", async () => {
    await db
      .insert(users)
      .values({ id: "usr_rej", email: "rej@example.com", name: "Rej", role: "partner" });
    const first = await applyToProgram(db, null, {
      userId: "usr_rej",
      email: "rej@example.com",
      program: { slug: slugA },
      name: "Initial Channel",
      note: "First try",
    });
    expect(first.status).toBe("pending");

    await setPartnerStatus(db, null, first.id, "rejected", "usr_owner", {
      reason: "Please share your channel URL",
    });

    const reapplied = await applyToProgram(db, null, {
      userId: "usr_rej",
      email: "rej@example.com",
      program: { slug: slugA },
      name: "Updated Channel",
      note: "https://youtube.com/@updated",
      customCode: "UPDATED1",
    });
    expect(reapplied.id).toBe(first.id);
    expect(reapplied.status).toBe("pending");
    expect(reapplied.statusReason).toBeNull();
    expect(reapplied.name).toBe("Updated Channel");
    expect(reapplied.applicationNote).toBe("https://youtube.com/@updated");
    expect(reapplied.requestedCode).toBe("UPDATED1");

    const audits = await db.select().from(auditEvents).where(eq(auditEvents.subjectId, first.id));
    expect(audits.some((event) => event.type === "partner.reapplied")).toBe(true);
  });

  it("counts Stripe as connected once the permission check verifies the webhook", async () => {
    await writeStripePermissions(db, { keyValid: true, webhookVerified: false });
    expect((await getAdminOnboardingStatus(db)).billingProviders.stripe).toBe(false);

    await writeStripePermissions(db, { keyValid: true, webhookVerified: true });
    expect((await getAdminOnboardingStatus(db)).billingProviders.stripe).toBe(true);
  });

  it("filters partners by search query (name, email, code) and programId", async () => {
    const p1 = await createPartnerForTest(db, programA, {
      name: "Alice Creator",
      email: "alice@creator.test",
      externalId: "ext_alice",
    });
    const p2 = await createPartnerForTest(db, programB, {
      name: "Bob Enterprise",
      email: "bob@ent.test",
    });

    const byProgram = await listPartners(db, { programId: programB });
    expect(byProgram.map((row) => row.id)).toEqual([p2]);

    const byName = await listPartners(db, { query: "alice" });
    expect(byName.map((row) => row.id)).toEqual([p1]);

    const byEmail = await listPartners(db, { query: "bob@ent" });
    expect(byEmail.map((row) => row.id)).toEqual([p2]);

    const aliceRow = byName[0];
    expect(aliceRow?.code).toBeTruthy();
    const byCode = await listPartners(db, { query: aliceRow?.code ?? "" });
    expect(byCode.map((row) => row.id)).toEqual([p1]);

    // Wildcards in search input are escaped literally.
    const wildcard = await listPartners(db, { query: "%" });
    expect(wildcard).toHaveLength(0);
  });

  it("delivers a signed test webhook immediately and records the outcome", async () => {
    const endpointId = "whe_test_1";
    await db.insert(webhookEndpoints).values({
      id: endpointId,
      url: "https://hooks.example.com/rewards",
      description: "Test sink",
      eventTypes: [],
      enabled: true,
    });

    const received: { header: string; body: string }[] = [];
    const okFetch = (async (_input: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      received.push({
        header: headers.get(WEBHOOK_SIGNATURE_HEADER) ?? "",
        body: typeof init?.body === "string" ? init.body : "",
      });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const now = new Date("2026-11-24T12:00:00Z");
    const okResult = await sendTestWebhook(db, {
      endpointId,
      authSecret: SECRET,
      fetch: okFetch,
      now,
    });
    expect(okResult).toMatchObject({ ok: true, status: 200, error: null });
    expect(received).toHaveLength(1);
    const valid = await verifyWebhookSignature({
      secret: endpointSecret(SECRET, endpointId),
      header: received[0]?.header ?? "",
      body: received[0]?.body ?? "",
      now,
    });
    expect(valid).toBe(true);
    const parsed: unknown = JSON.parse(received[0]?.body ?? "{}");
    expect(parsed).toMatchObject({ type: "payout.confirmed", test: true });

    const failFetch = (async () => new Response("nope", { status: 502 })) as typeof fetch;
    const failResult = await sendTestWebhook(db, {
      endpointId,
      authSecret: SECRET,
      fetch: failFetch,
      now,
    });
    expect(failResult).toMatchObject({ ok: false, status: 502, error: "HTTP 502" });

    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpointId));
    expect(deliveries).toHaveLength(2);
    expect(deliveries.map((row) => row.status).toSorted()).toEqual(["failed", "succeeded"]);
  });

  it("sends to a private address only when the instance allows it", async () => {
    const endpointId = "whe_private_1";
    await db.insert(webhookEndpoints).values({
      id: endpointId,
      url: "http://localhost:3111/hooks/x",
      description: null,
      eventTypes: [],
      enabled: true,
    });
    let sent = 0;
    const okFetch = (async () => {
      sent++;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const now = new Date("2026-11-24T12:00:00Z");
    const refused = await sendTestWebhook(db, {
      endpointId,
      authSecret: SECRET,
      fetch: okFetch,
      now,
    });
    expect(refused).toMatchObject({ ok: false, status: null });
    expect(sent).toBe(0);
    const allowed = await sendTestWebhook(db, {
      endpointId,
      authSecret: SECRET,
      fetch: okFetch,
      now,
      allowPrivate: true,
    });
    expect(allowed).toMatchObject({ ok: true, status: 200 });
    expect(sent).toBe(1);
  });
});
