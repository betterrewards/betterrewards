import { billingProviderSchema, payoutProviderSchema } from "../../lib/provider-ids";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireOwner } from "../auth/session.server";
import { billingConnector } from "../billing/connectors";
import { saveBillingPlatforms } from "../billing/platforms";
import { getContext } from "../context";
import { disconnectPayoutProvider } from "../payout-providers/registry";
import { testPayoutProviderConnection } from "../payout-providers/service";
import { adminDeps } from "../provider-actions";
import { ServiceError } from "../services/errors";
import { announceInstanceChange } from "../services/change-events";

// Setup actions whose result is the same for every integration, dispatched by provider id:
// billing connectors (`billing/connectors.ts`) and payout channels (`payout-providers/registry.ts`)
// answer the same `ProviderAdmin` contract. Actions with a provider's own types (its setup view,
// saving its settings, its test and sync results) are one-liners in the provider's `fns.ts`.

const billingProviderInput = z.object({ provider: billingProviderSchema });
const payoutProviderInput = z.object({ provider: payoutProviderSchema });

// --- Billing providers --------------------------------------------------------------------------

export const disconnectBillingProviderFn = createServerFn({ method: "POST" })
  .validator(billingProviderInput)
  .handler(async ({ data }) => {
    const deps = await adminDeps("confirmed_owner");
    const { admin } = billingConnector(data.provider);
    if (!admin.disconnect) {
      throw new ServiceError("unsupported", `${data.provider} keeps no connection to remove`, 404);
    }
    await admin.disconnect(deps, deps.userId);
    await announceInstanceChange(deps.db, deps.jobs);
    return { ok: true } as const;
  });

/** Processes a recorded event again. */
export const retryBillingEventFn = createServerFn({ method: "POST" })
  .validator(billingProviderInput.extend({ id: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const deps = await adminDeps("staff");
    const { events } = billingConnector(data.provider);
    if (!events.retry) {
      throw new ServiceError("unsupported", `${data.provider} events cannot be retried`, 404);
    }
    await events.retry(deps, data.id);
  });

/** Platform selection is independent of credentials so environment-managed providers can use it. */
export const saveBillingPlatformsFn = createServerFn({ method: "POST" })
  .validator(
    billingProviderInput.extend({
      platforms: z
        .array(z.enum(["web", "ios", "android"]))
        .min(1)
        .max(3),
    }),
  )
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    const platforms = await saveBillingPlatforms(ctx.db, {
      provider: data.provider,
      platforms: data.platforms,
      actorUserId: owner.id,
    });
    await announceInstanceChange(ctx.db, ctx.jobs);
    return { ok: true as const, platforms };
  });

// --- Payout channels ----------------------------------------------------------------------------

export const disconnectPayoutProviderFn = createServerFn({ method: "POST" })
  .validator(payoutProviderInput)
  .handler(async ({ data }) => {
    const deps = await adminDeps("confirmed_owner");
    await disconnectPayoutProvider(deps, data.provider, deps.userId);
    await announceInstanceChange(deps.db, deps.jobs);
    return { ok: true } as const;
  });

/** Every channel's client answers the same test (`PayoutProviderClient.testConnection`). */
export const testPayoutProviderFn = createServerFn({ method: "POST" })
  .validator(payoutProviderInput)
  .handler(async ({ data }) => {
    await requireOwner();
    const ctx = getContext();
    return testPayoutProviderConnection({ db: ctx.db, env: ctx.env }, data.provider);
  });
