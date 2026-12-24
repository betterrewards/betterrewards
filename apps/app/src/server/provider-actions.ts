import type { BillingProvider } from "../lib/provider-ids";
import { requireConfirmedOwner, requireOwner, requireStaff } from "./auth/session.server";
import { readBillingPlatforms } from "./billing/platforms";
import { getContext } from "./context";
import type { Database } from "./db/index";
import type { Env } from "./env";
import type { ProviderAdminDeps } from "./provider-admin";
import type { JobSender } from "./queue";
import { announceInstanceChange } from "./services/change-events";

// The bodies of the setup actions every integration offers (`ProviderAdmin`). Each provider's
// `fns.ts` declares its server functions as one-liners over these, passing its own connector:
// the types (setup view, save input, results) are inferred from it, and the session checks,
// change notice and setup-page dependencies are the same for every provider.

/** The setup-page dependencies after the session check (`userId` is the acting user). */
export async function adminDeps(
  role: "owner" | "confirmed_owner" | "staff",
): Promise<ProviderAdminDeps<Env> & { userId: string }> {
  const viewer = await {
    owner: requireOwner,
    confirmed_owner: requireConfirmedOwner,
    staff: requireStaff,
  }[role]();
  const ctx = getContext();
  return {
    db: ctx.db,
    env: ctx.env,
    jobs: ctx.jobs,
    appUrl: ctx.env.APP_URL,
    canEdit: viewer.role === "owner",
    userId: viewer.id,
  };
}

/** A billing provider's setup page: its view, the platforms it covers and recent events. */
export async function billingSetupAction<View extends object, Event extends object>(connector: {
  id: BillingProvider;
  admin: { view(deps: ProviderAdminDeps<Env>): Promise<View> };
  events: { list(db: Database, limit: number): Promise<Event[]> };
}) {
  const deps = await adminDeps("staff");
  const [config, platforms, events] = await Promise.all([
    connector.admin.view(deps),
    readBillingPlatforms(deps.db, connector.id),
    connector.events.list(deps.db, 50),
  ]);
  return { config: { ...config, platforms }, events, canEdit: deps.canEdit };
}

/** Saves an integration's settings (already validated by its schema); the owner, confirmed. */
export async function saveConfigAction<Input, Result extends object>(
  save: { run(deps: ProviderAdminDeps<Env>, input: Input, actorUserId: string): Promise<Result> },
  input: Input,
): Promise<Result> {
  const deps = await adminDeps("confirmed_owner");
  const result = await save.run(deps, input, deps.userId);
  await announceInstanceChange(deps.db, deps.jobs);
  return result;
}

/** Read-only check of the saved credentials against the provider. */
export async function testConnectionAction<Result extends object>(admin: {
  test(deps: ProviderAdminDeps<Env>): Promise<Result>;
}): Promise<Result> {
  const deps = await adminDeps("staff");
  const result = await admin.test(deps);
  // A check can prove the connection (Stripe records the key's grants).
  await announceInstanceChange(deps.db, deps.jobs);
  return result;
}

/** Runs a billing provider's reconciliation now instead of at its next scheduled run. */
export async function syncNowAction<Result extends object>(connector: {
  sync: {
    run(deps: { db: Database; env: Env; jobs: JobSender; now: () => Date }): Promise<Result>;
  };
}): Promise<Result> {
  const deps = await adminDeps("owner");
  return connector.sync.run({ db: deps.db, env: deps.env, jobs: deps.jobs, now: () => new Date() });
}
