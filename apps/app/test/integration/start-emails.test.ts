import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  clickDaily,
  partnerProfiles,
  partners,
  programMaterials,
  settings,
  users,
  webPrices,
} from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { sendNotification } from "~/server/services/notifications";
import {
  queueStartEmails,
  readStopLink,
  stopEmailsUrl,
  stopStartEmails,
} from "~/server/services/start-emails";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const SECRET = "s".repeat(40);
const APP_URL = "https://rewards.example.com";
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

describe("start emails", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let program: string;
  let sent: EmailMessage[] = [];
  let failing = false;
  const mailer = {
    send: async (message: EmailMessage) => {
      if (failing) throw new Error("mail server down");
      sent.push(message);
    },
  };
  const deps = () => ({ db, mailer, appUrl: APP_URL, authSecret: SECRET });
  const last = () => sent.at(-1)?.text ?? "";

  /** What a sweep queues now, as "type:partner". */
  const due = async () => {
    const queued: string[] = [];
    await queueStartEmails(
      db,
      {
        send: async (_name, data) => {
          const { type, partnerId } = data as { type: string; partnerId: string };
          queued.push(`${type}:${partnerId}`);
        },
      },
      new Date(),
    );
    return queued;
  };
  const partner = async (welcomedDaysAgo: number | null, set: object = {}) => {
    const id = await createPartnerForTest(db, program);
    const welcomedAt = welcomedDaysAgo === null ? null : daysAgo(welcomedDaysAgo);
    await db
      .update(partners)
      .set({ welcomedAt, ...set })
      .where(eq(partners.id, id));
    return id;
  };
  const row = async (id: string) => {
    const [found] = await db.select().from(partners).where(eq(partners.id, id));
    if (!found) throw new Error("partner");
    return found;
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    await db.update(settings).set({ businessName: "Acme" });
    program = await createProgramForTest(db, {
      name: "Acme Partners",
      duration: { kind: "fixed_months", months: 12 },
    });
  });
  afterAll(async () => {
    await drop?.();
  });
  beforeEach(async () => {
    sent = [];
    failing = false;
    await db.delete(partners);
    await db
      .update(settings)
      .set({ startEmails: true, contactEmail: "hi@acme.example", installVerifiedAt: new Date() });
  });

  it("counts from the welcome email, which retries do not move", async () => {
    const id = await partner(null);
    const before = (await row(id)).updatedAt;
    expect(await due()).toEqual([]);
    await sendNotification(deps(), { type: "partner_approved", partnerId: id });
    expect(last()).toContain("if you already mention Acme somewhere");
    const { welcomedAt, updatedAt } = await row(id);
    expect(welcomedAt).not.toBeNull();
    // Nothing the Admin API shows has changed.
    expect(updatedAt).toEqual(before);
    await sendNotification(deps(), { type: "partner_approved", partnerId: id });
    expect((await row(id)).welcomedAt).toEqual(welcomedAt);
  });

  it("is due on days 3 to 7, then once more from day 10, for those without visitors", async () => {
    await partner(2);
    const third = await partner(4);
    await partner(8);
    const tenth = await partner(11, { startEmailAt: daysAgo(7) });
    await partner(11, { startEmailAt: daysAgo(4) });
    await partner(11);
    await partner(18, { startEmailAt: daysAgo(14) });
    await partner(4, { startEmailAt: daysAgo(1) });
    await partner(4, { status: "suspended" });
    await partner(4, { leftAt: new Date() });
    expect(await due()).toEqual([`partner_start:${third}`, `partner_check_in:${tenth}`]);
  });

  it("stops with visitors or an entered code, not with a bot or their own tries", async () => {
    const id = await partner(4);
    const counts = (values: object, day = "2026-12-30") =>
      db
        .insert(clickDaily)
        .values({ partnerId: id, day, lastClickAt: new Date(), ...values })
        .onConflictDoUpdate({
          target: [clickDaily.partnerId, clickDaily.day, clickDaily.tenantId],
          set: values,
        });
    await counts({ clicks: 3 });
    await counts({ visits: 1 });
    await counts({ visits: 1 }, "2026-12-31");
    expect(await due()).toHaveLength(1);
    await counts({ visits: 2 });
    expect(await due()).toEqual([]);
    // Queued before the visits, sent after them: not any more.
    expect(await sendNotification(deps(), { type: "partner_start", partnerId: id })).toBe(0);
    await counts({ visits: 0, codeEntries: 1 });
    expect(await due()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("follows the owner's switch, contact email and install", async () => {
    await partner(4);
    await partner(11, { startEmailAt: daysAgo(7) });
    expect(await due()).toHaveLength(2);
    await db.update(settings).set({ contactEmail: null });
    expect(await due()).toHaveLength(1);
    // Visits may not be counted at all: "no visits yet" could be wrong.
    await db.update(settings).set({ installVerifiedAt: null });
    expect(await due()).toEqual([]);
    await db.update(settings).set({ installVerifiedAt: new Date(), startEmails: false });
    expect(await due()).toEqual([]);
  });

  it("goes out once, and again only when sending failed", async () => {
    const id = await partner(4);
    const start = { type: "partner_start", partnerId: id };
    failing = true;
    await expect(sendNotification(deps(), start)).rejects.toThrow("mail server down");
    expect((await row(id)).startEmailAt).toBeNull();
    failing = false;
    expect(await sendNotification(deps(), start)).toBe(1);
    expect(await sendNotification(deps(), start)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      subject: "Already mention Acme? Swap in your link",
      replyTo: "hi@acme.example",
      unsubscribeUrl: stopEmailsUrl(APP_URL, SECRET, id),
    });
  });

  it("is written from what the owner and the partner entered", async () => {
    await db
      .insert(users)
      .values({ id: "usr_pat", email: "pat@example.com", role: "partner", locale: "en" });
    await db.insert(partnerProfiles).values({
      userId: "usr_pat",
      websiteUrl: "https://best.example",
      channels: [{ kind: "youtube", url: "https://youtube.com/@pat" }],
    });
    await db.insert(webPrices).values({
      id: "price_pro",
      productId: "prod_pro",
      currency: "usd",
      unitAmount: 1990,
      recurringInterval: "month",
      recurringIntervalCount: 1,
      active: true,
    });
    await db.update(settings).set({
      tagline: "Invoices that write themselves",
      payoutDay: 1,
      payoutMinimums: { usd: 10_000 },
    });
    const send = async (locale: "en" | "zh") => {
      await db.update(users).set({ locale }).where(eq(users.id, "usr_pat"));
      const id = await partner(4, { userId: "usr_pat" });
      await sendNotification(deps(), { type: "partner_start", partnerId: id });
      const text = last();
      await db.delete(partners);
      return text;
    };
    const english = await send("en");
    expect(english).toContain("One customer can earn you up to: $47.76");
    expect(english).toContain("20% of each payment for 12 months, on a price of $19.90 a month.");
    expect(english).toContain("- On best.example: add Acme where readers already look");
    expect(english).toContain("- On YouTube: put your link in the first line");
    expect(english).toMatch(/Acme: Invoices that write themselves\nMy partner link: https:\/\//);
    expect(english).toContain(
      "Commissions are paid out every month, once they are 30 days old and come to $100.00.",
    );
    const chinese = await send("zh");
    expect(chinese).toContain("一位客户最多能给你带来：US$47.76");
    expect(chinese).toContain("佣金满 30 天、累计达到 US$100.00 后，每月打款。");

    // The owner's own text comes first, with the partner's link in it.
    await db.insert(programMaterials).values([
      { id: "mat_1", programId: program, kind: "text", title: "Post", body: "Try Acme: {link}" },
      { id: "mat_2", programId: program, kind: "text", title: "Facts", body: "Founded in 2020" },
    ]);
    const own = await send("en");
    expect(own).toMatch(/Try Acme: https:\/\/saas\.example\.com\?via=/);
    expect(own).not.toContain("Founded in 2020");
    expect(own).not.toContain("My partner link");
  });

  it("asks one question on day 10", async () => {
    const id = await partner(11, { startEmailAt: daysAgo(7) });
    expect(await sendNotification(deps(), { type: "partner_check_in", partnerId: id })).toBe(1);
    expect(sent[0]?.subject).toBe("What’s missing before you share Acme?");
    expect(last()).toContain("1. I haven’t tried Acme myself yet.");
    expect(await due()).toEqual([]);
  });

  it("stops for the address with the signed link, in all its programs", async () => {
    const other = await createProgramForTest(db, { name: "Agencies", slug: "agencies" });
    const first = await partner(4, { email: "kim@example.com" });
    const second = await createPartnerForTest(db, other, { email: "Kim@example.com" });
    await db
      .update(partners)
      .set({ welcomedAt: daysAgo(4) })
      .where(eq(partners.id, second));
    expect(await due()).toHaveLength(2);

    const url = new URL(stopEmailsUrl(APP_URL, SECRET, first));
    const link = { p: url.searchParams.get("p") ?? "", t: url.searchParams.get("t") ?? "" };
    expect(await stopStartEmails(db, SECRET, { ...link, p: second })).toBe(false);
    expect(await stopStartEmails(db, SECRET, { ...link, t: "" })).toBe(false);
    expect(await readStopLink(db, SECRET, link)).toEqual({ stopped: false });
    expect(await due()).toHaveLength(2);

    // The secret was rotated since the email went out.
    expect(await stopStartEmails(db, ["n".repeat(40), SECRET], link)).toBe(true);
    expect(await readStopLink(db, SECRET, link)).toEqual({ stopped: true });
    expect(await due()).toEqual([]);
  });
});
