import { billingProviderInfo, primaryBillingProvider } from "../../lib/billing-providers";
import type { Database } from "../db/index";
import type { Env } from "../env";
import { adminChecklist } from "./insights";
import { getJobsHealth } from "./jobs-health";
import { networkInUse } from "./network";
import { getAdminOnboardingStatus } from "./onboarding";
import { countReadyPayouts, payoutPreview } from "./payouts";
import {
  adminOverview,
  countPendingNetworkApplications,
  countUnpaidPayouts,
  partnerStatusCounts,
} from "./queries";

// The admin layout's menu and the overview. A page load runs both, after the layout's guard read
// the onboarding status: what they share is read once (server/request-cache.ts).

/** What the admin menu needs: which optional pages to show and what waits for action. */
export async function adminMenu(db: Database, env: Env) {
  const [partnerCounts, networkApplications, network, ready, unpaid, status] = await Promise.all([
    partnerStatusCounts(db),
    countPendingNetworkApplications(db),
    networkInUse(db, env),
    countReadyPayouts(db),
    countUnpaidPayouts(db),
    getAdminOnboardingStatus(db, env),
  ]);
  return {
    // "Integrations" opens the provider the owner actually uses.
    integrationsHome: billingProviderInfo(primaryBillingProvider(status.billingProviders))
      .adminPath,
    showNetwork: network || networkApplications > 0,
    activePartners: partnerCounts.approved,
    pendingPartners: partnerCounts.pending,
    networkApplications,
    // Partners ready for a new batch, plus batch payouts not yet marked paid.
    payoutsToAct: ready + unpaid,
  };
}

/** The overview page. */
export async function adminHome(db: Database, env: Env, now: Date) {
  const [overview, checklist, readiness, payoutStats, jobsHealth] = await Promise.all([
    adminOverview(db, now),
    adminChecklist(db),
    getAdminOnboardingStatus(db, env),
    payoutPreview(db),
    getJobsHealth(db),
  ]);
  return {
    ...overview,
    jobsHealth,
    payoutReadyCount: new Set(payoutStats.ready.map((row) => row.partnerId)).size,
    payoutBlockedCount: new Set(payoutStats.missingMethod.map((row) => row.partnerId)).size,
    checklist,
    readiness: {
      billingProviders: readiness.billingProviders,
      billingDone: readiness.billingDone,
      installDone: readiness.installDone,
      attributionDone: readiness.attributionDone,
      mobileEventsDone: readiness.mobileEventsDone,
      launchReady: readiness.launchReady,
    },
    /** Saved and switched on (proven or not), per billing provider. */
    billingConnected: readiness.billingConnected,
  };
}
