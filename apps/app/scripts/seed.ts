// Demo data for local development: `DATABASE_URL=... OWNER_EMAIL=you@example.com pnpm seed`.
// Everything here is fictional (example.com addresses, made-up Stripe ids). Run it on an empty,
// migrated database; it refuses to run when partners already exist.
import { createClickId, createEarning, createId } from "@better-rewards/core";
import { eq } from "drizzle-orm";
import { closeDatabase, createDatabase } from "../src/server/db/index";
import {
  clicks,
  commissionEntries,
  partners,
  payouts,
  referralCodes,
  referrals,
  users,
} from "../src/server/db/schema/index";
import { approveDueEntries } from "../src/server/services/ledger";
import { createPartner, setPartnerStatus } from "../src/server/services/partners";
import { createPayoutBatch, markPayoutPaid } from "../src/server/services/payouts";
import { createProgram } from "../src/server/services/programs";

const DAY = 24 * 60 * 60 * 1000;

async function main() {
  const url = process.env.DATABASE_URL;
  const ownerEmail = (process.env.OWNER_EMAIL ?? "owner@example.com").toLowerCase();
  if (!url) throw new Error("DATABASE_URL is required");
  const db = createDatabase(url, { max: 2 });
  try {
    if ((await db.$count(partners)) > 0) {
      console.info("[seed] partners already exist; nothing to do");
      return;
    }
    const now = new Date();
    const [owner] = await db
      .insert(users)
      .values({ id: createId("usr"), email: ownerEmail, name: "Owner", role: "owner" })
      .onConflictDoUpdate({ target: users.email, set: { role: "owner" } })
      .returning();
    const ownerId = owner?.id ?? "";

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
        eligibleStripeProductIds: [],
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
        eligibleStripeProductIds: [],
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
      const rows = Array.from({ length: 60 + index * 40 }, (_, i) => ({
        id: createClickId(),
        partnerId,
        code: code?.code ?? "demo",
        source: i % 4 === 0 ? ("short_link" as const) : ("snippet" as const),
        landingUrl: "https://saas.example.com/",
        referrer: referrers[i % 3] ?? null,
        referrerHost: referrers[i % 3] ? new URL(referrers[i % 3] ?? "").hostname : null,
        isBot: i % 9 === 0,
        createdAt: new Date(now.getTime() - ((i * 7) % 30) * DAY - i * 60_000),
      }));
      await db.insert(clicks).values(rows);
    }

    // Referred customers with earnings at different ages: some past the hold period.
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
            stripeCustomerId: `cus_demo${String(customer).padStart(4, "0")}`,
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
    const batchId = await createPayoutBatch(db, { adapter: "manual", actorUserId: ownerId, now });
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
