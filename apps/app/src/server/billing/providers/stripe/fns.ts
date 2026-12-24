import { createServerFn } from "@tanstack/react-start";
import { requireConfirmedOwner, requireStaff } from "../../../auth/session.server";
import { getContext } from "../../../context";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { ServiceError } from "../../../services/errors";
import { announceInstanceChange } from "../../../services/change-events";
import { importCatalog } from "./catalog";
import { getStripe, invalidateStripe } from "./clients";
import { stripeConnector } from "./connector";
import { stripeKeyInput, stripeWebhookSecretInput } from "./schema";
import { saveStripeWebhookSecret } from "./setup";

// The Stripe setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`), then what only Stripe has. Event retries are shared by id
// (`fns/providers.ts`).

export const getStripeSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(stripeConnector),
);

/** Connects Stripe: validates the key, stores it encrypted and creates the webhook endpoint. */
export const saveStripeKeyFn = createServerFn({ method: "POST" })
  .validator(stripeKeyInput)
  .handler(({ data }) => saveConfigAction(stripeConnector.admin.save, data));

/** The read-only permission check. */
export const checkStripeFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(stripeConnector.admin),
);

/** The manual fallback: the signing secret of an endpoint the owner made in Stripe. */
export const saveStripeWebhookSecretFn = createServerFn({ method: "POST" })
  .validator(stripeWebhookSecretInput)
  .handler(async ({ data }) => {
    const owner = await requireConfirmedOwner();
    const ctx = getContext();
    try {
      await saveStripeWebhookSecret(
        { db: ctx.db, env: ctx.env },
        { secret: data.secret, actorUserId: owner.id },
      );
      await announceInstanceChange(ctx.db, ctx.jobs);
    } finally {
      invalidateStripe();
    }
    return { ok: true } as const;
  });

/** Imports the Stripe products and prices programs can be limited to. */
export const importCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireStaff();
  const ctx = getContext();
  const { account } = await getStripe(ctx);
  if (!account) throw new ServiceError("stripe_not_configured", "No Stripe key is set");
  return importCatalog(ctx.db, account, user.id);
});
