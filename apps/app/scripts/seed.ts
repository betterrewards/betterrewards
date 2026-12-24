// Demo data for local development: `DATABASE_URL=... SEED_OWNER_EMAIL=you@example.com pnpm seed`.
// Everything here is fictional (example.com addresses, made-up Stripe ids). Run it on an empty,
// migrated database; it refuses to run when partners already exist.
import { type ClickEvent, createClickId, createEarning, createId } from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../src/server/analytics/postgres-store";
import { closeDatabase, createDatabase } from "../src/server/db/index";
import {
  commissionEntries,
  partners,
  payouts,
  referralCodes,
  referrals,
  settings,
} from "../src/server/db/schema/index";
import { approveDueEntries } from "../src/server/services/ledger";
import { createOwner } from "../src/server/services/owner";
import { createPartner, setPartnerStatus } from "../src/server/services/partners";
import { createPayoutBatch, markPayoutPaid } from "../src/server/services/payouts";
import { createProgram } from "../src/server/services/programs";

const DAY = 24 * 60 * 60 * 1000;

async function main() {
  const url = process.env.DATABASE_URL;
  const ownerEmail = process.env.SEED_OWNER_EMAIL ?? "owner@example.com";
  if (!url) throw new Error("DATABASE_URL is required");
  const db = createDatabase(url, { max: 2 });
  try {
    if ((await db.$count(partners)) > 0) {
      console.info("[seed] partners already exist; nothing to do");
      return;
    }
    const now = new Date();
    const { userId: ownerId } = await createOwner(db, ownerEmail, { replace: true });
    await db
      .insert(settings)
      .values({ id: 1, businessName: "Acme SaaS" })
      .onConflictDoUpdate({
        target: [settings.tenantId, settings.id],
        set: { businessName: "Acme SaaS" },
      });

    const programId = await createProgram(
      db,
      null,
      {
        name: "Creator program",
        slug: "creators",
        destinationUrl: "https://saas.example.com/",
        rate: { type: "percent", bps: 3000 },
        duration: { kind: "fixed_months", months: 12 },
        holdDays: 30,
        attributionWindowDays: 30,
        discount: null,
        webProductIds: [],
        isDefault: true,
      },
      ownerId,
    );
    await createProgram(
      db,
      null,
      {
        name: "Agency bounty",
        slug: "agencies",
        destinationUrl: "https://saas.example.com/teams",
        rate: { type: "flat", amount: 5_000, currency: "usd" },
        duration: { kind: "first_payment" },
        holdDays: 14,
        attributionWindowDays: 60,
        discount: null,
        webProductIds: [],
      },
      ownerId,
    );

    const people = [
      { name: "Ada Example", email: "ada@example.com", approve: true },
      { name: "Grace Sample", email: "grace@example.com", approve: true },
      { name: "Linus Demo", email: "linus@example.com", approve: false },
      { name: "Mia Placeholder", email: "mia@example.com", approve: true },
    ];
    const partnerIds: string[] = [];
    for (const person of people) {
      partnerIds.push(
        await createPartner(
          db,
          null,
          { ...person, programId, externalId: `ext-${person.name.split(" ")[0]?.toLowerCase()}` },
          ownerId,
        ),
      );
    }
    await setPartnerStatus(db, null, partnerIds[3] ?? "", "suspended", ownerId);

    // Clicks over the last 30 days for the two active partners.
    const referrers = ["https://video.example.org/watch", "https://news.example.net/post", null];
    for (const [index, partnerId] of partnerIds.slice(0, 2).entries()) {
      const [code] = await db
        .select()
        .from(referralCodes)
        .where(eq(referralCodes.partnerId, partnerId));
      // A varied daily pattern, so the clicks chart reads as a chart instead of a wall of
      // equally tall bars.
      const dailyPattern = [
        1, 4, 2, 7, 3, 0, 5, 2, 8, 1, 3, 6, 1, 4, 7, 2, 5, 0, 3, 8, 1, 6, 2, 4, 7, 1, 5, 3, 2, 6,
      ];
      const events: ClickEvent[] = [];
      // 60 days: the recent 30 drive the chart, the older 30 give the dashboard a real delta.
      for (let day = 0; day < 60; day += 1) {
        const recent = day < 30;
        const base = dailyPattern[day % 30] ?? 0;
        const count = Math.round(base * (recent ? 1 : 0.7)) + (recent ? index * 2 : index);
        for (let k = 0; k < count; k += 1) {
          const i = events.length;
          events.push({
            clickId: createClickId(),
            partnerId,
            code: code?.code ?? "demo",
            source: i % 4 === 0 ? ("short_link" as const) : ("snippet" as const),
            landingUrl: "https://saas.example.com/",
            referrer: referrers[i % 3] ?? null,
            country: null,
            isBot: i % 9 === 0,
            occurredAt: new Date(now.getTime() - day * DAY - k * 43 * 60_000),
          });
        }
      }
      const analytics = createPostgresAnalyticsStore(db);
      for (const event of events) await analytics.recordClick(event);
    }

    // Referred customers with earnings at different ages: some past the hold period.
    // Realistic-looking Stripe ids — the portal only ever shows them masked.
    const demoCustomerIds = [
      "cus_QZ8xK2mN9vBq",
      "cus_T4rWpL7yHd3e",
      "cus_M9cBnJ5aFg2X",
      "cus_Kw6eVtR3zP8s",
      "cus_Hy2nDqL8mCv5",
      "cus_Rt5uGx7wNb1z",
      "cus_Fp3kJq9sEa6d",
      "cus_Vn8mZc4tYu2o",
      "cus_Ed7wSb1xKr9g",
      "cus_Lq4vN6hTj3pm",
    ];
    let customer = 0;
    for (const partnerId of partnerIds.slice(0, 2)) {
      for (const ageDays of [75, 50, 35, 10, 3]) {
        customer++;
        const createdAt = new Date(now.getTime() - ageDays * DAY);
        const [referral] = await db
          .insert(referrals)
          .values({
            id: createId("ref"),
            partnerId,
            customerKey:
              demoCustomerIds.at((customer - 1) % demoCustomerIds.length) ?? `cus_${customer}`,
            source: "click",
            createdAt,
          })
          .returning();
        const entry = createEarning({
          partnerId,
          referralId: referral?.id ?? "",
          amount: 900 + customer * 150,
          currency: "usd",
          paymentKey: `pi_demo${String(customer).padStart(4, "0")}`,
          holdDays: 30,
          now: createdAt,
        });
        await db.insert(commissionEntries).values({
          ...entry,
          programId,
          commissionableRevenue: (900 + customer * 150) * 3,
        });
      }
    }

    await approveDueEntries(db, now);
    // Pay out what was approved, then let newer earnings stay pending.
    const batchId = await createPayoutBatch(db, { actorUserId: ownerId, now });
    if (batchId) {
      const [first] = await db.select().from(payouts).where(eq(payouts.batchId, batchId));
      if (first) {
        await markPayoutPaid(db, first.id, {
          reference: "demo-transfer-001",
          actorUserId: ownerId,
          now,
        });
      }
    }
    console.info(`[seed] demo data created; sign in as ${ownerEmail}`);
  } finally {
    await closeDatabase(db);
  }
}

main().catch((error: unknown) => {
  console.error("[seed] failed", error);
  process.exit(1);
});
