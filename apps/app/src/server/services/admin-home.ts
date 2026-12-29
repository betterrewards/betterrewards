import type { Database } from "../db/index";
import type { Env } from "../env";
import { adminChecklist } from "./insights";
import { getJobsHealth } from "./jobs-health";
import { getAdminOnboardingStatus } from "./onboarding";
import { countReadyPayouts, payoutPreview } from "./payouts";
import { countProductImages } from "./product-images";
import { adminOverview, countUnpaidPayouts, partnerStatusCounts } from "./queries";
import { readSettings } from "./settings";

// The admin layout's menu and the overview. A page load runs both, after the layout's guard read
// the onboarding status: what they share is read once (server/request-cache.ts).

/** What the admin menu needs: what waits for action. */
export async function adminMenu(db: Database) {
  const [partnerCounts, ready, unpaid] = await Promise.all([
    partnerStatusCounts(db),
    countReadyPayouts(db),
    countUnpaidPayouts(db),
  ]);
  return {
    activePartners: partnerCounts.approved,
    pendingPartners: partnerCounts.pending,
    // Partners ready for a new batch, plus batch payouts not yet marked paid.
    payoutsToAct: ready + unpaid,
  };
}

/** The overview page. */
export async function adminHome(db: Database, env: Env, now: Date) {
  const [overview, checklist, readiness, payoutStats, jobsHealth, settings, images] =
    await Promise.all([
      adminOverview(db, now),
      adminChecklist(db),
      getAdminOnboardingStatus(db, env),
      payoutPreview(db),
      getJobsHealth(db),
      readSettings(db),
      countProductImages(db),
    ]);
  return {
    ...overview,
    jobsHealth,
    payoutReadyCount: new Set(payoutStats.ready.map((row) => row.partnerId)).size,
    payoutBlockedCount: new Set(payoutStats.missingMethod.map((row) => row.partnerId)).size,
    checklist,
    /** What the product page still lacks; the overview reminds the owner until both are there. */
    productPageMissing: { images: images === 0, tagline: !settings?.tagline },
    readiness: {
      billingProviders: readiness.billingProviders,
      billingDone: readiness.billingDone,
      billingLive: readiness.billingLive,
      installDone: readiness.installDone,
      attributionDone: readiness.attributionDone,
      mobileEventsDone: readiness.mobileEventsDone,
      launchReady: readiness.launchReady,
    },
    /** Saved and switched on (proven or not), per billing provider. */
    billingConnected: readiness.billingConnected,
  };
}
