import { createId, isPaidSearchLandingUrl } from "@betterrewards/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { lockKey } from "~/server/db/lock";
import {
  auditEvents,
  clicks,
  partners,
  riskFlags,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import { runRiskSweepJob, type JobDeps } from "~/server/jobs/index";
import type { JobSender } from "~/server/queue";
import { deleteAccount } from "~/server/services/account";
import { savePayeeDetails } from "~/server/services/payees";
import { setPartnerStatus } from "~/server/services/partners";
import { partnerDetail, portalOverview } from "~/server/services/queries";
import {
  confirmRiskFlagBySuspendingPartner,
  dismissRiskFlag,
  listRiskFlags,
  parseRiskEvidence,
  sweepRiskFlags,
} from "~/server/services/risk";
import { createWebhookEndpoint, deliverDueWebhooks } from "~/server/services/webhooks";
import { NOW } from "../helpers/clock";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

// Risk hints: hints only, evidence without payout details, and lifecycle rules
// (dismissed stays dismissed, cleared when the details change, nothing clears on bad reads).

const ACTOR = "usr_owner";
const SECRET = "s".repeat(40);
const DISPOSABLE = "mailinator.com";
const SLACK_URL = "https://hooks.slack.com/services/T00000000/B00000000/secretsegmentvalue";

type PartnerSeed = { partnerId: string; userId: string };

const ibanPayee = (value: string) => ({
  method: "bank_transfer" as const,
  details: "",
  structured: {
    kind: "bank_transfer" as const,
    currency: "EUR" as const,
    accountHolderName: "Ada Example",
    iban: value,
  },
});

/** How many queries reach Postgres while `run` runs. */
async function countQueries(run: () => Promise<unknown>): Promise<number> {
  let queries = 0;
  const descriptor = Object.getOwnPropertyDescriptor(Client.prototype, "query");
  const originalQuery = descriptor?.value;
  Object.defineProperty(Client.prototype, "query", {
    value: function (this: unknown, ...args: unknown[]) {
      queries++;
      return Reflect.apply(originalQuery, this, args);
    },
  });
  try {
    await run();
  } finally {
    if (descriptor) Object.defineProperty(Client.prototype, "query", descriptor);
  }
  return queries;
}

describe("risk hints", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let seq = 0;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  afterAll(async () => {
    await drop?.();
  });

  async function scenario() {
    const n = ++seq;
    const programId = await createProgramForTest(db, {
      name: `Risk Program ${n}`,
      destinationUrl: "https://saas.example.com/",
      webProductIds: [],
    });
    async function partner(input: {
      name?: string;
      email: string;
      approve?: boolean;
      programId?: string;
      withAccount?: boolean;
    }): Promise<PartnerSeed> {
      let userId = createId("usr");
      if (input.withAccount !== false) {
        // One account per email: the same person joining a second program reuses it.
        const [existingUser] = await db
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.email}) = ${input.email.toLowerCase()}`);
        if (existingUser) {
          userId = existingUser.id;
        } else {
          await seedUser(db, { id: userId, email: input.email, role: "partner" });
        }
      }
      const partnerId = await createPartnerForTest(db, input.programId ?? programId, {
        name: input.name ?? "Risk Partner",
        email: input.email,
        approve: input.approve ?? true,
      });
      return { partnerId, userId };
    }
    return { programId, partner };
  }

  const sweep = (now: Date = NOW, authSecret: string | string[] = SECRET) =>
    sweepRiskFlags({ db, authSecret, now });

  async function flagsOf(partnerId: string) {
    return db
      .select()
      .from(riskFlags)
      .where(eq(riskFlags.partnerId, partnerId))
      .orderBy(asc(riskFlags.kind), asc(riskFlags.subject));
  }

  async function flagOf(partnerId: string, kind: string, subject: string) {
    const row = (await flagsOf(partnerId)).find(
      (flag) => flag.kind === kind && flag.subject === subject,
    );
    expect(row, `flag ${kind}/${subject} for ${partnerId}`).toBeDefined();
    return row!;
  }

  async function addClicks(
    partnerId: string,
    input: { count: number; landingUrl: string; at: Date; isBot?: boolean },
  ) {
    await db.insert(clicks).values(
      Array.from({ length: input.count }, (_, index) => ({
        id: createId("clk"),
        partnerId,
        code: "riskclick",
        source: "snippet" as const,
        landingUrl: input.landingUrl,
        isBot: input.isBot ?? false,
        createdAt: new Date(input.at.getTime() + index * 60_000),
      })),
    );
  }

  async function addSelfBlocked(
    partnerId: string,
    at: Date,
    count = 1,
    type = "referral.self_blocked",
  ) {
    await db.insert(auditEvents).values(
      Array.from({ length: count }, () => ({
        id: createId("aud"),
        type,
        subjectType: "partner",
        subjectId: partnerId,
        data: { source: "click", provider: "stripe" },
        createdAt: at,
      })),
    );
  }

  async function setPayee(userId: string, input: Parameters<typeof savePayeeDetails>[3]) {
    await savePayeeDetails(db, SECRET, userId, input);
  }

  it("flags both accounts sharing payout details, with partner ids only in the evidence", async () => {
    const { partner } = await scenario();
    const secondProgram = await createProgramForTest(db, {
      name: "Second Program",
      destinationUrl: "https://saas.example.com/",
      webProductIds: [],
    });
    const a = await partner({ name: "Ada", email: "ada-risk@example.com" });
    const aAgain = await partner({
      name: "Ada",
      email: "ada-risk@example.com",
      programId: secondProgram,
    });
    const b = await partner({ name: "Ben", email: "ben-risk@example.com" });
    const PAYEE = "shared-payee@example.com";
    await setPayee(a.userId, { method: "paypal", details: ` ${PAYEE.toUpperCase()} ` });
    await setPayee(b.userId, { method: "paypal", details: PAYEE });

    const result = await sweep();
    expect(result.created).toBe(3);

    const [aFlag] = (await flagsOf(a.partnerId)).filter((f) => f.kind === "shared_payout");
    expect(aFlag?.subject).toBe(b.userId);
    expect(aFlag?.evidence).toEqual({ partnerIds: [b.partnerId] });
    const [bFlag] = (await flagsOf(b.partnerId)).filter((f) => f.kind === "shared_payout");
    expect(bFlag?.subject).toBe(a.userId);
    // The other account's partner ids: Ada's membership in both programs.
    expect(bFlag?.evidence).toEqual({
      partnerIds: [a.partnerId, aAgain.partnerId].toSorted(),
    });
    // One person in two programs is not a match with themselves.
    expect(await flagsOf(aAgain.partnerId)).toHaveLength(1);

    // The payout detail itself appears nowhere: not in flags, audit or deliveries.
    const [flagRows, auditRows, deliveryRows] = await Promise.all([
      db.select().from(riskFlags),
      db.select().from(auditEvents),
      db.select().from(webhookDeliveries),
    ]);
    const everywhere = JSON.stringify({ flagRows, auditRows, deliveryRows });
    expect(everywhere).not.toContain(PAYEE);
    expect(everywhere).not.toContain(PAYEE.toUpperCase());
  });

  it("does not match across methods, other methods, free text, or short values", async () => {
    const { partner } = await scenario();
    const paypalUser = await partner({ email: "pp@example.com" });
    const wiseUser = await partner({ email: "wise@example.com" });
    await setPayee(paypalUser.userId, { method: "paypal", details: "same@example.com" });
    await setPayee(wiseUser.userId, { method: "wise", details: "same@example.com" });

    const bankA = await partner({ email: "banka@example.com" });
    const bankB = await partner({ email: "bankb@example.com" });
    await setPayee(bankA.userId, {
      method: "bank_transfer",
      details: "DE89 3704 0044 0532 0130 00",
    });
    await setPayee(bankB.userId, {
      method: "bank_transfer",
      details: "DE89 3704 0044 0532 0130 00",
    });

    const ibanA = await partner({ email: "ibana@example.com" });
    const ibanB = await partner({ email: "ibanb@example.com" });
    await setPayee(ibanA.userId, ibanPayee("DE89 3704 0044 0532 0130 00"));
    await setPayee(ibanB.userId, ibanPayee("de89370400440532013000"));

    const otherA = await partner({ email: "othera@example.com" });
    const otherB = await partner({ email: "otherb@example.com" });
    await setPayee(otherA.userId, { method: "other", details: "cash-in-envelope" });
    await setPayee(otherB.userId, { method: "other", details: "cash-in-envelope" });

    const shortA = await partner({ email: "shorta@example.com" });
    const shortB = await partner({ email: "shortb@example.com" });
    await setPayee(shortA.userId, { method: "paypal", details: "a@b.c" });
    await setPayee(shortB.userId, { method: "paypal", details: "a@b.c" });

    await sweep();
    expect(await flagsOf(paypalUser.partnerId)).toHaveLength(0);
    expect(await flagsOf(wiseUser.partnerId)).toHaveLength(0);
    expect(await flagsOf(bankA.partnerId)).toHaveLength(0);
    expect(await flagsOf(otherA.partnerId)).toHaveLength(0);
    expect(await flagsOf(shortA.partnerId)).toHaveLength(0);
    // The structured IBAN pair does match, grouped spacing notwithstanding.
    expect((await flagsOf(ibanA.partnerId))[0]?.kind).toBe("shared_payout");
    expect((await flagsOf(ibanB.partnerId))[0]?.kind).toBe("shared_payout");
  });

  it("flags disposable domains from partner and account email, parents included", async () => {
    const { partner } = await scenario();
    const direct = await partner({ email: `ada@${DISPOSABLE}` });
    const viaAccount = await partner({ email: "second@example.com", withAccount: false });
    const accountUserId = createId("usr");
    await seedUser(db, {
      id: accountUserId,
      email: `sub@x.${DISPOSABLE}`,
      role: "partner",
    });
    await db
      .update(partners)
      .set({ userId: accountUserId })
      .where(eq(partners.id, viaAccount.partnerId));
    // A label-boundary lookalike (the list itself contains notmailinator.com, so use this form).
    const lookalike = await partner({ email: "ada@notmailinator.example.com" });
    const normal = await partner({ email: "normal@example.com" });

    await sweep();
    expect(await flagOf(direct.partnerId, "disposable_email", DISPOSABLE)).toMatchObject({
      evidence: { domain: DISPOSABLE, matchedDomain: DISPOSABLE },
    });
    expect(await flagOf(viaAccount.partnerId, "disposable_email", DISPOSABLE)).toMatchObject({
      evidence: { domain: `x.${DISPOSABLE}`, matchedDomain: DISPOSABLE },
    });
    expect(await flagsOf(lookalike.partnerId)).toHaveLength(0);
    expect(await flagsOf(normal.partnerId)).toHaveLength(0);
  });

  it("counts paid-search clicks in SQL agreeing with the core rule, bots excluded", async () => {
    const { partner } = await scenario();
    const examples = [
      "https://saas.example.com/pricing?gclid=abc123",
      "https://saas.example.com/pricing?via=ada&gbraid=xyz",
      "https://saas.example.com/?utm_medium=CPC",
      "https://saas.example.com/?gclid=",
      "https://saas.example.com/?fbclid=abc123",
      "https://saas.example.com/?utm_medium=email",
      "https://saas.example.com/?xgclid=abc123",
      "https://saas.example.com/pricing#gclid=abc123",
      "https://saas.example.com/#/pricing?gclid=abc123",
      "https://saas.example.com/?GCLID=abc123",
      "https://saas.example.com/?gclid=&gclid=abc123",
      "https://saas.example.com/?utm_medium=cpc_brand",
    ];
    const seeded: { partnerId: string; url: string }[] = [];
    for (const [index, url] of examples.entries()) {
      const seededPartner = await partner({ email: `click${index}@example.com` });
      await addClicks(seededPartner.partnerId, {
        count: 5,
        landingUrl: url,
        at: new Date(`2026-06-05T10:${String(index).padStart(2, "0")}:00Z`),
      });
      seeded.push({ partnerId: seededPartner.partnerId, url });
    }
    // Four human clicks plus bots never reach five.
    const below = await partner({ email: "below@example.com" });
    await addClicks(below.partnerId, {
      count: 4,
      landingUrl: "https://saas.example.com/?gclid=abc",
      at: new Date("2026-06-05T11:00:00Z"),
    });
    await addClicks(below.partnerId, {
      count: 5,
      landingUrl: "https://saas.example.com/?gclid=abc",
      at: new Date("2026-06-05T12:00:00Z"),
      isBot: true,
    });
    // The threshold case with its evidence, and last month's as its own flag.
    const threshold = await partner({ email: "threshold@example.com" });
    await addClicks(threshold.partnerId, {
      count: 5,
      landingUrl: "https://saas.example.com/pricing?gclid=abc&via=ada",
      at: new Date("2026-06-06T09:00:00Z"),
    });
    await addClicks(threshold.partnerId, {
      count: 6,
      landingUrl: "https://saas.example.com/pricing?utm_medium=ppc",
      at: new Date("2026-05-06T09:00:00Z"),
    });

    await sweep();
    for (const { partnerId, url } of seeded) {
      const hasFlag = (await flagsOf(partnerId)).some((flag) => flag.kind === "paid_search");
      expect({ url, hasFlag }).toEqual({ url, hasFlag: isPaidSearchLandingUrl(url) });
    }
    expect(await flagsOf(below.partnerId)).toHaveLength(0);
    expect(await flagOf(threshold.partnerId, "paid_search", "2026-06")).toMatchObject({
      evidence: {
        month: "2026-06",
        clicks: 5,
        parameters: ["gclid"],
        landingPage: "https://saas.example.com/pricing",
      },
    });
    expect(await flagOf(threshold.partnerId, "paid_search", "2026-05")).toMatchObject({
      evidence: { month: "2026-05", clicks: 6, parameters: ["utm_medium"] },
    });
  });

  it("flags blocked self-referrals by month, and monthly hints never auto-clear", async () => {
    const { partner } = await scenario();
    const self = await partner({ email: "self-risk@example.com" });
    const other = await partner({ email: "other-risk@example.com" });
    await addSelfBlocked(self.partnerId, new Date("2026-06-03T10:00:00Z"), 2);
    await addSelfBlocked(self.partnerId, new Date("2026-05-03T10:00:00Z"), 1);
    await addSelfBlocked(self.partnerId, new Date("2026-06-03T10:00:00Z"), 3, "partner.approved");

    await sweep();
    expect(await flagOf(self.partnerId, "self_referral", "2026-06")).toMatchObject({
      evidence: { month: "2026-06", count: 2 },
    });
    expect(await flagsOf(other.partnerId)).toHaveLength(0);
    const june = JSON.stringify(await flagsOf(self.partnerId));
    expect(june).not.toContain("self-risk@example.com");

    // In July the May flag is outside the two-month window, but monthly hints stay put.
    await sweep(new Date("2026-07-10T08:00:00Z"));
    expect((await flagOf(self.partnerId, "self_referral", "2026-05")).status).toBe("open");
    expect((await flagOf(self.partnerId, "self_referral", "2026-06")).status).toBe("open");
  });

  it("keeps dismissed hints dismissed, clears changed details, and reopens them later", async () => {
    const { partner } = await scenario();
    const a = await partner({ email: "life-a@example.com" });
    const b = await partner({ email: "life-b@example.com" });
    await setPayee(a.userId, { method: "paypal", details: "life-payee@example.com" });
    await setPayee(b.userId, { method: "paypal", details: "life-payee@example.com" });

    await sweep();
    const aFlag = await flagOf(a.partnerId, "shared_payout", b.userId);
    await dismissRiskFlag(db, aFlag.id, ACTOR, "Family account, checked.", NOW);
    expect((await flagOf(a.partnerId, "shared_payout", b.userId)).status).toBe("dismissed");
    const [dismissAudit] = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "risk_flag.dismissed"));
    expect(JSON.stringify(dismissAudit?.data ?? {})).not.toContain("Family account");

    // Ben changes his payout details: his open hint clears, Ada's dismissed one stays dismissed.
    await setPayee(b.userId, { method: "paypal", details: "moved@example.com" });
    const clearedRun = await sweep(new Date("2026-06-11T08:00:00Z"));
    expect(clearedRun.cleared).toBe(1);
    expect((await flagOf(b.partnerId, "shared_payout", a.userId)).status).toBe("cleared");
    expect((await flagOf(a.partnerId, "shared_payout", b.userId)).status).toBe("dismissed");

    // Changing back reopens Ben's hint; Ada's stays dismissed (staff decided).
    await setPayee(b.userId, { method: "paypal", details: "life-payee@example.com" });
    const reopenedRun = await sweep(new Date("2026-06-12T08:00:00Z"));
    expect(reopenedRun.reopened).toBe(1);
    const reopened = await flagOf(b.partnerId, "shared_payout", a.userId);
    expect(reopened.status).toBe("open");
    expect(reopened.resolvedAt).toBeNull();
  });

  it("makes a new flag for a new month and for another account sharing the details", async () => {
    const { partner } = await scenario();
    const monthly = await partner({ email: "monthly@example.com" });
    await addClicks(monthly.partnerId, {
      count: 5,
      landingUrl: "https://saas.example.com/?gclid=abc",
      at: new Date("2026-06-05T09:00:00Z"),
    });
    await sweep();
    const june = await flagOf(monthly.partnerId, "paid_search", "2026-06");
    await dismissRiskFlag(db, june.id, ACTOR, null, NOW);
    await addClicks(monthly.partnerId, {
      count: 5,
      landingUrl: "https://saas.example.com/?gclid=abc",
      at: new Date("2026-07-05T09:00:00Z"),
    });
    await sweep(new Date("2026-07-10T08:00:00Z"));
    expect((await flagOf(monthly.partnerId, "paid_search", "2026-06")).status).toBe("dismissed");
    expect((await flagOf(monthly.partnerId, "paid_search", "2026-07")).status).toBe("open");

    const a = await partner({ email: "share-a@example.com" });
    const b = await partner({ email: "share-b@example.com" });
    const c = await partner({ email: "share-c@example.com" });
    for (const who of [a, b, c]) {
      await setPayee(who.userId, { method: "paypal", details: "trio@example.com" });
    }
    await sweep();
    const toB = await flagOf(a.partnerId, "shared_payout", b.userId);
    await dismissRiskFlag(db, toB.id, ACTOR, null, NOW);
    await sweep();
    expect((await flagOf(a.partnerId, "shared_payout", b.userId)).status).toBe("dismissed");
    expect((await flagOf(a.partnerId, "shared_payout", c.userId)).status).toBe("open");
  });

  it("clears nothing when payout details cannot be decrypted", async () => {
    const { partner } = await scenario();
    const a = await partner({ email: "blind-a@example.com" });
    const b = await partner({ email: "blind-b@example.com" });
    await setPayee(a.userId, { method: "paypal", details: "blind@example.com" });
    await setPayee(b.userId, { method: "paypal", details: "blind@example.com" });
    await sweep();
    expect((await flagsOf(a.partnerId)).some((f) => f.kind === "shared_payout")).toBe(true);

    const blind = await sweep(new Date("2026-06-13T08:00:00Z"), "x".repeat(40));
    expect(blind.cleared).toBe(0);
    expect((await flagsOf(a.partnerId)).find((f) => f.kind === "shared_payout")?.status).toBe(
      "open",
    );
    expect((await flagsOf(b.partnerId)).find((f) => f.kind === "shared_payout")?.status).toBe(
      "open",
    );
  });

  it("skips rejected and departed partners, but checks pending ones", async () => {
    const { partner } = await scenario();
    const pending = await partner({ email: `pending@${DISPOSABLE}`, approve: false });
    const rejected = await partner({ email: `rejected@${DISPOSABLE}` });
    await setPartnerStatus(db, null, rejected.partnerId, "rejected", ACTOR, { now: NOW });
    const departed = await partner({ email: `departed@${DISPOSABLE}` });
    await db
      .update(partners)
      .set({ leftAt: NOW, status: "suspended" })
      .where(eq(partners.id, departed.partnerId));

    await sweep();
    expect(await flagsOf(pending.partnerId)).toHaveLength(1);
    expect(await flagsOf(rejected.partnerId)).toHaveLength(0);
    expect(await flagsOf(departed.partnerId)).toHaveLength(0);
  });

  it("sends partner.flagged once per new hint, never for changed evidence", async () => {
    const { partner } = await scenario();
    const endpoint = await createWebhookEndpoint(
      db,
      {
        url: "https://hooks.example.com/rewards",
        description: null,
        eventTypes: ["partner.flagged"],
        kind: "webhook",
      },
      { userId: ACTOR },
      { allowPrivate: false },
      SECRET,
    );
    const a = await partner({ email: "event-a@example.com" });
    const b = await partner({ email: "event-b@example.com" });
    await setPayee(a.userId, { method: "paypal", details: "event-payee@example.com" });
    await setPayee(b.userId, { method: "paypal", details: "event-payee@example.com" });

    await sweep();
    const payloads = async () =>
      (
        await db
          .select()
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.endpointId, endpoint.id))
      )
        .map((row) => row.payload as { type: string; data: Record<string, unknown> })
        .filter((payload) => payload.type === "partner.flagged");
    expect(await payloads()).toHaveLength(2);
    const [first] = await payloads();
    expect(Object.keys(first?.data ?? {}).toSorted()).toEqual([
      "flag_id",
      "kind",
      "partner_id",
      "program_id",
    ]);
    expect(JSON.stringify(first)).not.toContain("event-payee@example.com");

    await sweep();
    expect(await payloads()).toHaveLength(2);
  });

  it("sends chat destinations one summary when a sweep finds more than five hints", async () => {
    const { partner } = await scenario();
    await createWebhookEndpoint(
      db,
      {
        url: "https://hooks.example.com/rewards",
        description: null,
        eventTypes: ["partner.flagged"],
        kind: "webhook",
      },
      { userId: ACTOR },
      { allowPrivate: false },
      SECRET,
    );
    await createWebhookEndpoint(
      db,
      { url: SLACK_URL, description: null, eventTypes: ["partner.flagged"], kind: "slack" },
      { userId: ACTOR },
      { allowPrivate: false },
      SECRET,
    );
    for (let i = 0; i < 6; i++) {
      await partner({ email: `many${i}@${DISPOSABLE}` });
    }
    const result = await sweep();
    expect(result.created).toBe(6);

    const [webhookEndpoint] = await db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.kind, "webhook"));
    const [chatEndpoint] = await db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.kind, "slack"));
    const deliveriesOf = async (endpointId: string) =>
      db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpointId));
    expect(await deliveriesOf(webhookEndpoint!.id)).toHaveLength(6);
    const chatDeliveries = await deliveriesOf(chatEndpoint!.id);
    expect(chatDeliveries).toHaveLength(1);
    expect(chatDeliveries[0]?.eventType).toBe("partner.flagged_summary");

    const calls: { url: string; body: string }[] = [];
    const delivered = await deliverDueWebhooks(db, {
      authSecret: SECRET,
      appUrl: "https://rewards.example.com",
      now: () => NOW,
      allowPrivate: true,
      fetch: async (url: unknown, init?: RequestInit) => {
        calls.push({ url: String(url), body: typeof init?.body === "string" ? init.body : "" });
        return new Response("ok", { status: 200 });
      },
    });
    expect(delivered.delivered).toBe(7);
    const slackCalls = calls.filter((call) => call.url.startsWith("https://hooks.slack.com/"));
    expect(slackCalls).toHaveLength(1);
    expect(slackCalls[0]?.body).toContain("6 new risk hints need a look");
    expect(slackCalls[0]?.body).toContain("/admin/partners/risk");
  });

  it("suspends through the partner service and confirms the hint, in both directions", async () => {
    const { partner } = await scenario();
    const approved = await partner({ email: `ok@${DISPOSABLE}` });
    await sweep();
    const flag = await flagOf(approved.partnerId, "disposable_email", DISPOSABLE);
    await confirmRiskFlagBySuspendingPartner(db, null, flag.id, ACTOR, NOW);
    const [row] = await db.select().from(partners).where(eq(partners.id, approved.partnerId));
    expect(row?.status).toBe("suspended");
    expect(await flagOf(approved.partnerId, "disposable_email", DISPOSABLE)).toMatchObject({
      status: "confirmed",
      resolvedBy: ACTOR,
    });
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.subjectId, flag.id));
    expect(audits.map((a) => a.type)).toContain("risk_flag.confirmed");

    // Someone suspended meanwhile: confirming still works and does not break.
    const meanwhile = await partner({ email: `meanwhile@${DISPOSABLE}` });
    await sweep();
    const meanwhileFlag = await flagOf(meanwhile.partnerId, "disposable_email", DISPOSABLE);
    await setPartnerStatus(db, null, meanwhile.partnerId, "suspended", ACTOR, { now: NOW });
    await confirmRiskFlagBySuspendingPartner(db, null, meanwhileFlag.id, ACTOR, NOW);
    expect((await flagOf(meanwhile.partnerId, "disposable_email", DISPOSABLE)).status).toBe(
      "confirmed",
    );
  });

  it("a hint settled meanwhile suspends nobody, and a rejected partner is never let back in", async () => {
    const { partner } = await scenario();
    const settled = await partner({ email: `settled@${DISPOSABLE}` });
    const rejected = await partner({ email: `turned-down@${DISPOSABLE}` });
    await sweep();
    const statusOf = async (partnerId: string) =>
      (await db.select().from(partners).where(eq(partners.id, partnerId)))[0]?.status;

    const settledFlag = await flagOf(settled.partnerId, "disposable_email", DISPOSABLE);
    await dismissRiskFlag(db, settledFlag.id, ACTOR, null, NOW);
    await expect(
      confirmRiskFlagBySuspendingPartner(db, null, settledFlag.id, ACTOR, NOW),
    ).rejects.toMatchObject({ code: "invalid_state" });
    expect(await statusOf(settled.partnerId)).toBe("approved");

    const rejectedFlag = await flagOf(rejected.partnerId, "disposable_email", DISPOSABLE);
    await setPartnerStatus(db, null, rejected.partnerId, "rejected", ACTOR, { now: NOW });
    await expect(
      confirmRiskFlagBySuspendingPartner(db, null, rejectedFlag.id, ACTOR, NOW),
    ).rejects.toMatchObject({ code: "partner_not_active" });
    expect(await statusOf(rejected.partnerId)).toBe("rejected");

    // The decision on them is made: the next sweep closes their hint.
    expect((await sweep()).cleared).toBe(1);
    expect((await flagOf(rejected.partnerId, "disposable_email", DISPOSABLE)).status).toBe(
      "cleared",
    );
  });

  it("names a few accounts each when many share one payout destination", async () => {
    const { partner } = await scenario();
    const group: PartnerSeed[] = [];
    for (let i = 0; i < 12; i++) {
      const member = await partner({ email: `agency${i}@example.com` });
      await setPayee(member.userId, { method: "paypal", details: "agency-payee@example.com" });
      group.push(member);
    }
    expect((await sweep()).created).toBe(12 * 5);
    for (const member of group) {
      const flags = await flagsOf(member.partnerId);
      expect(flags).toHaveLength(5);
      expect(flags.map((flag) => flag.subject)).not.toContain(member.userId);
    }
    // The same accounts are named again, so nothing is new.
    expect(await sweep()).toMatchObject({ created: 0, reopened: 0, cleared: 0 });
  });

  it("refuses to suspend a pending partner or dismiss a settled hint", async () => {
    const { partner } = await scenario();
    const pending = await partner({ email: `wait@${DISPOSABLE}`, approve: false });
    await sweep();
    const flag = await flagOf(pending.partnerId, "disposable_email", DISPOSABLE);
    await expect(confirmRiskFlagBySuspendingPartner(db, null, flag.id, ACTOR, NOW)).rejects.toThrow(
      /Only an approved partner/,
    );
    expect((await flagOf(pending.partnerId, "disposable_email", DISPOSABLE)).status).toBe("open");
    const [row] = await db.select().from(partners).where(eq(partners.id, pending.partnerId));
    expect(row?.status).toBe("pending");

    await expect(dismissRiskFlag(db, flag.id, ACTOR, "x".repeat(501), NOW)).rejects.toThrow(
      /too long/,
    );
    await dismissRiskFlag(db, flag.id, ACTOR, "seen", NOW);
    await expect(dismissRiskFlag(db, flag.id, ACTOR, null, NOW)).rejects.toThrow(/no longer open/);
  });

  it("deletes a deleted account's hints and hints naming it", async () => {
    const { partner } = await scenario();
    const a = await partner({ email: "gone-a@example.com" });
    const b = await partner({ email: `gone-b@${DISPOSABLE}` });
    await setPayee(a.userId, { method: "paypal", details: "gone@example.com" });
    await setPayee(b.userId, { method: "paypal", details: "gone@example.com" });
    await sweep();
    expect((await flagsOf(b.partnerId)).length).toBeGreaterThanOrEqual(2);

    await deleteAccount(db, null, a.userId, NOW);
    expect(await flagsOf(a.partnerId)).toHaveLength(0);
    const bFlags = await flagsOf(b.partnerId);
    expect(bFlags.some((f) => f.kind === "shared_payout")).toBe(false);
    expect(bFlags.some((f) => f.kind === "disposable_email")).toBe(true);
  });

  it("queues webhook delivery from the job handler when hints are found", async () => {
    const { partner } = await scenario();
    await partner({ email: `job@${DISPOSABLE}` });
    const sentJobs: { name: string; data: object }[] = [];
    const jobs: JobSender = {
      async send(name, data) {
        sentJobs.push({ name, data });
        return "job";
      },
    };
    const deps: JobDeps = {
      db,
      jobs,
      authSecret: SECRET,
      fetch: globalThis.fetch,
      now: () => NOW,
      mailer: null,
      appUrl: null,
      promotionCodes: null,
    };
    await createWebhookEndpoint(
      db,
      {
        url: "https://hooks.example.com/rewards",
        description: null,
        eventTypes: [],
        kind: "webhook",
      },
      { userId: ACTOR },
      { allowPrivate: false },
      SECRET,
    );
    const result = await runRiskSweepJob(deps);
    expect(result.created).toBe(1);
    expect(sentJobs).toEqual([{ name: "webhook-delivery", data: {} }]);
  });

  it("shows partners and the Admin API nothing new", async () => {
    const { partner } = await scenario();
    const risky = await partner({ email: `hidden@${DISPOSABLE}` });
    await sweep();
    const [flag] = await flagsOf(risky.partnerId);
    const portal = await portalOverview(db, risky.partnerId, NOW);
    expect(JSON.stringify(portal)).not.toContain(flag?.id ?? "rsk_missing");
    const detail = await partnerDetail(db, risky.partnerId);
    expect(detail).not.toHaveProperty("openRiskFlags");
    expect(detail).not.toHaveProperty("riskFlags");
  });

  it("reads malformed evidence back as null instead of failing", async () => {
    const { partner } = await scenario();
    const risky = await partner({ email: "malformed@example.com" });
    await db.execute(
      sql`insert into risk_flags (id, partner_id, kind, subject, status, evidence, first_seen_at, last_seen_at)
        values (${createId("rsk")}, ${risky.partnerId}, 'disposable_email', 'mailinator.com', 'open', '{"bogus":true}'::jsonb, ${NOW}, ${NOW})`,
    );
    const [item] = await listRiskFlags(db, { view: "open" });
    expect(item?.evidence).toBeNull();
    expect(parseRiskEvidence("disposable_email", { domain: "x.example.com" })).toBeNull();
  });

  it("returns quietly when another sweep already holds the lock", async () => {
    const { partner } = await scenario();
    await partner({ email: `locked@${DISPOSABLE}` });
    const gate: { release?: () => void } = {};
    const lockedSignal: { resolve?: () => void } = {};
    const gatePromise = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const lockedPromise = new Promise<void>((resolve) => {
      lockedSignal.resolve = resolve;
    });
    const holding = db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_try_advisory_xact_lock(${lockKey("betterrewards:risk-sweep")})`,
      );
      lockedSignal.resolve?.();
      await gatePromise;
    });
    await lockedPromise;
    const skipped = await sweep();
    expect(skipped).toEqual({
      skipped: true,
      created: 0,
      reopened: 0,
      cleared: 0,
      eventsQueued: 0,
    });
    expect(await db.$count(riskFlags)).toBe(0);
    gate.release?.();
    await holding;

    const ran = await sweep();
    expect(ran.created).toBe(1);
  });

  it("sweeps 2,000 partners with a bounded number of queries, again and again", async () => {
    const { programId } = await scenario();
    const total = 2000;
    for (let start = 0; start < total; start += 400) {
      const indexes = Array.from({ length: Math.min(400, total - start) }, (_, i) => start + i);
      await db.insert(users).values(
        indexes.map((i) => ({
          id: `usr_bulk_${i}`,
          email: i % 2 === 0 ? `bulk${i}@${DISPOSABLE}` : `bulk${i}@example.com`,
          role: "partner" as const,
        })),
      );
      await db.insert(partners).values(
        indexes.map((i) => ({
          id: `ptr_bulk_${i}`,
          userId: `usr_bulk_${i}`,
          programId,
          status: "approved" as const,
          name: `Bulk ${i}`,
          email: i % 2 === 0 ? `bulk${i}@${DISPOSABLE}` : `bulk${i}@example.com`,
        })),
      );
    }
    // The first sweep, the next one (every hint is known), and one that clears them all.
    expect(
      await countQueries(async () => expect((await sweep()).created).toBe(total / 2)),
    ).toBeLessThan(40);
    expect(await countQueries(async () => expect((await sweep()).created).toBe(0))).toBeLessThan(
      40,
    );
    await db.update(partners).set({ email: sql`${partners.id} || '@example.com'` });
    await db.update(users).set({ email: sql`${users.id} || '@example.com'` });
    expect(
      await countQueries(async () => expect((await sweep()).cleared).toBe(total / 2)),
    ).toBeLessThan(40);
    expect(await db.$count(riskFlags, and(eq(riskFlags.kind, "disposable_email")))).toBe(total / 2);
  }, 180_000);
});
