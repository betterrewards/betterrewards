// A full demo instance for screenshots (README, website): `DATABASE_URL=... pnpm demo`.
// Fictional company "Acme Analytics" with a month of verified sales, partners at every stage and
// applications waiting. Run it on an empty, migrated database; it refuses when partners exist.
// Owner: owner@acme.example.com. Partner with the busiest portal: pat@example.net.
import { type ClickEvent, createClickId, createEarning, createId } from "@betterrewards/core";
import { eq, inArray } from "drizzle-orm";
import { createPostgresAnalyticsStore } from "../src/server/analytics/postgres-store";
import { closeDatabase, createDatabase } from "../src/server/db/index";
import {
  commissionEntries,
  partners,
  payouts,
  programs,
  billingEvents,
  webPrices,
  webProducts,
  webhookDeliveries,
  webhookEndpoints,
  referralCodes,
  referrals,
  settings,
  users,
} from "../src/server/db/schema/index";
import { approveDueEntries } from "../src/server/services/ledger";
import { PERMISSIONS } from "../src/server/billing/providers/stripe/account";
import {
  stripeConfigStore,
  writeStripePermissions,
} from "../src/server/billing/providers/stripe/credentials";
import { createOwner } from "../src/server/services/owner";
import { savePayeeDetails } from "../src/server/services/payees";
import { createPartner } from "../src/server/services/partners";
import { createPayoutBatch, markPayoutPaid } from "../src/server/services/payouts";
import { createProgram } from "../src/server/services/programs";

const DAY = 24 * 60 * 60 * 1000;
const OWNER = "owner@acme.example.com";
const SITE = "https://www.acme.example.com";

/** Deterministic noise, so every run draws the same charts. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const db = createDatabase(url, { max: 2 });
  const rand = random(7);
  const authSecret = process.env.AUTH_SECRET;
  try {
    if ((await db.$count(partners)) > 0) {
      console.info("[demo] partners already exist; nothing to do");
      return;
    }
    const now = new Date();
    const { userId: ownerId } = await createOwner(db, OWNER, { replace: true });
    const config = {
      businessName: "Acme Analytics",
      websiteUrl: SITE,
      about: "Product analytics for SaaS teams.",
      payoutDay: 15,
      payoutMinimums: { usd: 2_500 },
      autoApprovePartners: false,
      onboardingCompletedAt: now,
    };
    await db
      .insert(settings)
      .values({ id: 1, ...config })
      .onConflictDoUpdate({ target: [settings.tenantId, settings.id], set: config });

    // As after pasting a working restricted key (never used: the demo makes no Stripe calls).
    const stripePermissions = {
      keyValid: true,
      webhookVerified: true,
      ...Object.fromEntries(PERMISSIONS.map((permission) => [permission.key, true])),
    };
    if (authSecret) {
      await stripeConfigStore.write(
        db,
        { AUTH_SECRET: authSecret },
        {
          enabled: true,
          mode: "live",
          config: {
            apiKeyLast4: "wXyZ",
            webhookEndpointId: "we_1QdemoAcmeAnalytics",
            credentialsUpdatedAt: now.toISOString(),
            permissions: stripePermissions,
            permissionsCheckedAt: now.toISOString(),
          },
          secrets: {
            apiKey: ["rk", "live", "demo0000000000000000wXyZ"].join("_"),
            webhookSecret: ["whsec", "demo0000000000000000"].join("_"),
          },
          actorUserId: ownerId,
          audit: { demo: true },
        },
      );
    } else {
      await writeStripePermissions(db, stripePermissions, now);
    }

    const proId = await createProgram(
      db,
      null,
      {
        name: "Acme Pro",
        slug: "pro",
        destinationUrl: `${SITE}/pricing`,
        rate: { type: "percent", bps: 3_000 },
        duration: { kind: "first_payment" },
        holdDays: 30,
        attributionWindowDays: 30,
        discount: null,
        webProductIds: [],
        isDefault: true,
      },
      ownerId,
    );
    const teamsId = await createProgram(
      db,
      null,
      {
        name: "Acme Teams",
        slug: "teams",
        destinationUrl: `${SITE}/teams`,
        rate: { type: "flat", amount: 5_000, currency: "usd" },
        duration: { kind: "first_payment" },
        holdDays: 14,
        attributionWindowDays: 60,
        discount: null,
        webProductIds: [],
      },
      ownerId,
    );
    await db.update(programs).set({ listed: true }).where(eq(programs.id, proId));

    // Approved partners, busiest first. Pat's portal is the one in the screenshots.
    const active = [
      { name: "Pat Example", email: "pat@example.net", programId: proId, sales: 34, clicks: 14 },
      { name: "Ada Lovelace", email: "ada@example.com", programId: proId, sales: 14, clicks: 7 },
      { name: "Grace Sample", email: "grace@example.org", programId: proId, sales: 9, clicks: 5 },
      { name: "Sam Demo", email: "sam@example.com", programId: teamsId, sales: 4, clicks: 3 },
    ];
    const partnerIds: string[] = [];
    for (const [index, person] of active.entries()) {
      // Joined weeks ago, so the portal compares this month with the last one.
      const joinedAt = new Date(now.getTime() - (40 - index * 9) * DAY);
      const partnerId = await createPartner(
        db,
        null,
        { ...person, externalId: null, approve: true },
        ownerId,
        joinedAt,
      );
      await db.update(partners).set({ createdAt: joinedAt }).where(eq(partners.id, partnerId));
      partnerIds.push(partnerId);
    }
    // Pat already has an account, so the portal opens straight away after signing in.
    await db
      .insert(users)
      .values({
        id: createId("usr"),
        email: "pat@example.net",
        name: "Pat",
        role: "partner",
        onboardingCompletedAt: now,
      })
      .onConflictDoNothing();
    const [pat] = await db.select().from(users).where(eq(users.email, "pat@example.net"));
    if (pat) {
      await db
        .update(partners)
        .set({ userId: pat.id })
        .where(eq(partners.id, partnerIds[0] ?? ""));
      if (authSecret) {
        await savePayeeDetails(db, authSecret, pat.id, {
          method: "wise",
          details: "pat@example.net",
        });
      }
    }

    // Applications waiting for the owner, newest first.
    const applicants = [
      {
        name: "Riley Example",
        email: "riley@example.org",
        programId: proId,
        note: "Newsletter about SaaS metrics, 12k readers.",
        ageHours: 3,
      },
      {
        name: "Noah Fields",
        email: "noah@example.com",
        programId: teamsId,
        note: null,
        ageHours: 30,
      },
      {
        name: "Mia Chen",
        email: "mia@example.net",
        programId: proId,
        note: null,
        ageHours: 54,
      },
    ];
    for (const person of applicants) {
      const appliedAt = new Date(now.getTime() - person.ageHours * 60 * 60 * 1000);
      const id = await createPartner(
        db,
        null,
        { ...person, externalId: null, approve: false },
        null,
        appliedAt,
      );
      await db
        .update(partners)
        .set({ applicationNote: person.note, createdAt: appliedAt })
        .where(eq(partners.id, id));
    }

    // Clicks over 60 days: the recent 30 drive the charts, the older 30 give a real delta.
    const referrers = [
      "https://www.youtube.com/watch",
      "https://news.ycombinator.com/item",
      "https://www.linkedin.com/feed",
      null,
    ];
    const codes = await db
      .select()
      .from(referralCodes)
      .where(inArray(referralCodes.partnerId, partnerIds));
    const codeOf = (partnerId: string) =>
      codes.find((row) => row.partnerId === partnerId)?.code ?? "demo";
    const clickEvents: ClickEvent[] = [];
    for (const [index, partnerId] of partnerIds.entries()) {
      const perDay = active[index]?.clicks ?? 1;
      for (let day = 0; day < 60; day += 1) {
        const wave = 0.55 + 0.45 * Math.sin(day / 2.3) ** 2;
        const count = Math.round(perDay * wave * (day < 30 ? 1 : 0.75) * (0.6 + rand() * 0.8));
        for (let k = 0; k < count; k += 1) {
          const i = clickEvents.length;
          const referrer = referrers[i % referrers.length] ?? null;
          clickEvents.push({
            clickId: createClickId(),
            partnerId,
            code: codeOf(partnerId),
            source: i % 5 === 0 ? "short_link" : "snippet",
            landingUrl: `${SITE}/pricing`,
            referrer,
            country: null,
            isBot: i % 17 === 0,
            occurredAt: new Date(now.getTime() - day * DAY - k * 37 * 60_000 - 60_000),
          });
        }
      }
    }
    const analytics = createPostgresAnalyticsStore(db);
    for (const event of clickEvents) await analytics.recordClick(event);

    // Sales: this month's drive the dashboard; last month's are past the hold and payable.
    const prices = [2_900, 4_900, 9_900, 4_900, 2_900];
    let customer = 0;
    const sale = async (partnerId: string, programId: string, ageDays: number) => {
      customer += 1;
      const price = prices[customer % prices.length] ?? 2_900;
      const createdAt = new Date(now.getTime() - ageDays * DAY - (customer % 7) * 3_600_000);
      const [referral] = await db
        .insert(referrals)
        .values({
          id: createId("ref"),
          partnerId,
          customerKey: `cus_Demo${String(customer).padStart(6, "0")}`,
          source: customer % 3 === 0 ? "promotion_code" : "click",
          createdAt,
        })
        .returning();
      const amount = programId === teamsId ? 5_000 : Math.round(price * 0.3);
      const entry = createEarning({
        partnerId,
        referralId: referral?.id ?? "",
        amount,
        currency: "usd",
        paymentKey: `pi_demo${String(customer).padStart(6, "0")}`,
        holdDays: programId === teamsId ? 14 : 30,
        now: createdAt,
      });
      await db
        .insert(commissionEntries)
        .values({ ...entry, programId, commissionableRevenue: price });
    };
    for (const [index, partnerId] of partnerIds.entries()) {
      const person = active[index];
      if (!person) continue;
      // Spread over the days, so the charts have a bar on most of them.
      for (let n = 0; n < person.sales; n += 1) {
        await sale(partnerId, person.programId, Math.floor(((n + rand()) * 29) / person.sales));
      }
      const older = Math.ceil(person.sales * 0.75);
      for (let n = 0; n < older; n += 1) {
        await sale(partnerId, person.programId, 31 + Math.floor(((n + rand()) * 28) / older));
      }
    }
    // Last month's payout, already paid, then this month's approvals.
    const lastPayout = new Date(now.getTime() - 18 * DAY);
    await approveDueEntries(db, lastPayout);
    const batchId = await createPayoutBatch(db, { actorUserId: ownerId, now: lastPayout });
    if (batchId) {
      for (const payout of await db.select().from(payouts).where(eq(payouts.batchId, batchId))) {
        await markPayoutPaid(db, payout.id, {
          reference: `wise-${payout.id.slice(-6)}`,
          actorUserId: ownerId,
          now: lastPayout,
        });
      }
    }
    await approveDueEntries(db, now);

    // The Stripe catalog, recent Stripe events and an outbound webhook, for the settings pages.
    await db.insert(webProducts).values([
      { id: "prod_AcmePro", name: "Acme Pro", active: true },
      { id: "prod_AcmeTeams", name: "Acme Teams", active: true },
    ]);
    await db.insert(webPrices).values([
      {
        id: "price_ProMonthly",
        productId: "prod_AcmePro",
        currency: "usd",
        unitAmount: 4_900,
        recurringInterval: "month",
        recurringIntervalCount: 1,
        active: true,
      },
      {
        id: "price_ProYearly",
        productId: "prod_AcmePro",
        currency: "usd",
        unitAmount: 49_000,
        recurringInterval: "year",
        recurringIntervalCount: 1,
        active: true,
      },
      {
        id: "price_TeamsMonthly",
        productId: "prod_AcmeTeams",
        currency: "usd",
        unitAmount: 9_900,
        recurringInterval: "month",
        recurringIntervalCount: 1,
        active: true,
      },
    ]);
    const eventTypes = [
      "checkout.session.completed",
      "invoice.paid",
      "invoice.paid",
      "customer.subscription.updated",
      "invoice.paid",
      "charge.refunded",
    ];
    await db.insert(billingEvents).values(
      eventTypes.map((type, index) => {
        const at = new Date(now.getTime() - (index * 5 + 2) * 3_600_000);
        return {
          id: `evt_1QDemo${String(index).padStart(10, "0")}`,
          eventType: type,
          provider: "stripe" as const,
          environment: "Production",
          objectId: null,
          status:
            type === "customer.subscription.updated"
              ? ("ignored" as const)
              : ("processed" as const),
          outcome: {
            result:
              type === "charge.refunded"
                ? "reversed"
                : type === "invoice.paid" || type.startsWith("checkout")
                  ? "earned"
                  : "skipped",
          },
          providerCreatedAt: at,
          receivedAt: at,
          processedAt: at,
        };
      }),
    );
    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        id: createId("whe"),
        url: "https://api.acme.example.com/hooks/betterrewards",
        description: "Mark partners paid in our billing system",
        eventTypes: ["payout.confirmed"],
      })
      .returning();
    if (endpoint) {
      const paid = await db.select().from(payouts).where(eq(payouts.status, "paid"));
      await db.insert(webhookDeliveries).values(
        paid.map((payout) => ({
          id: createId("whd"),
          endpointId: endpoint.id,
          eventId: createId("evt"),
          eventType: "payout.confirmed",
          payload: { type: "payout.confirmed", data: { payout_id: payout.id } },
          status: "succeeded" as const,
          attempts: 1,
          lastStatusCode: 204,
          nextAttemptAt: lastPayout,
          deliveredAt: lastPayout,
        })),
      );
    }
    console.info(`[demo] Acme Analytics is ready; sign in as ${OWNER} or pat@example.net`);
  } finally {
    await closeDatabase(db);
  }
}

main().catch((error: unknown) => {
  console.error("[demo] failed", error);
  process.exit(1);
});
