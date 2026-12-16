import type { SessionUser } from "../auth/auth";
import type { SecretList } from "../crypto";
import type { Database } from "../db/index";
import type { Env } from "../env";
import { adminMenu } from "./admin-home";
import {
  getAdminOnboardingStatus,
  getPartnerOnboardingStatus,
  type PartnerAccount,
} from "./onboarding";
import { partnerNavCounts } from "./partner-nav";

// What the admin and portal layouts need when someone enters them, read in one request: who is
// signed in, whether they belong somewhere else first, and the sidebar. The layouts check this
// only on entering; each page's server function checks the session itself.

export type AdminShell =
  | { status: "signed-out" }
  | { status: "partner" }
  /** The owner has not finished setting up the instance. */
  | { status: "onboarding" }
  | { status: "ready"; viewer: SessionUser; menu: Awaited<ReturnType<typeof adminMenu>> };

export async function adminShell(
  db: Database,
  env: Env,
  viewer: SessionUser | null,
): Promise<AdminShell> {
  if (!viewer) return { status: "signed-out" };
  if (viewer.role === "partner") return { status: "partner" };
  const [onboarding, menu] = await Promise.all([
    viewer.role === "owner" ? getAdminOnboardingStatus(db, env) : null,
    adminMenu(db, env),
  ]);
  if (onboarding?.needsOnboarding) return { status: "onboarding" };
  return { status: "ready", viewer, menu };
}

export type PartnerShell =
  | { status: "signed-out" }
  /** A partner whose application is not finished yet. */
  | { status: "onboarding" }
  | {
      status: "ready";
      viewer: SessionUser;
      /** A program approved them; until then the portal shows only the overview and account. */
      approved: boolean;
      /** Approved somewhere, with open programs they have not joined. */
      canDiscover: boolean;
      counts: Awaited<ReturnType<typeof partnerNavCounts>>;
    };

export async function partnerShell(
  db: Database,
  secrets: SecretList,
  viewer: SessionUser | null,
  /** The viewer's account row as the session read it, so the check does not read it again. */
  account?: PartnerAccount,
): Promise<PartnerShell> {
  if (!viewer) return { status: "signed-out" };
  // The owner and admins may look at the portal; it has no onboarding for them.
  const [onboarding, counts] = await Promise.all([
    viewer.role === "partner"
      ? getPartnerOnboardingStatus(db, secrets, viewer.id, new Date(), account)
      : null,
    partnerNavCounts(db, viewer.id),
  ]);
  if (!onboarding) return { status: "ready", viewer, approved: true, canDiscover: false, counts };
  // Only an unfinished application sends the partner back to the wizard. One who applied and
  // closed the tab before its summary step goes straight in, e.g. from the welcome email's "get
  // your link".
  if (onboarding.needsOnboarding && !onboarding.requiredComplete) return { status: "onboarding" };
  return {
    status: "ready",
    viewer,
    approved: onboarding.hasApprovedProgram,
    canDiscover: onboarding.hasApprovedProgram && onboarding.hasOtherOpenPrograms,
    counts,
  };
}
