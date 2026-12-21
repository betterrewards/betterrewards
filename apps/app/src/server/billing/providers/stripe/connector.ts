import { eq } from "drizzle-orm";
import { HANDLED_STRIPE_EVENTS } from "@betterrewards/stripe";
import { billingProviderInfo } from "../../../../lib/billing-providers";
import { billingEvents, settings } from "../../../db/schema/index";
import { QUEUES } from "../../../queue";
import { ServiceError } from "../../../services/errors";
import { listWebCatalog } from "../../../services/queries";
import { stripeKeyInput } from "./schema";
import { configSave } from "../../../provider-admin";
import type { BillingConnector } from "../../connector";
import { checkStripe, importCatalog } from "./catalog";
import { getStripe, invalidateStripe, stripeWebhookUrl } from "./clients";
import {
  extractStripePermissions,
  readStripeCredentials,
  readStripePermissions,
  type StripeCredentialEnv,
  stripeConfigStore,
} from "./credentials";
import { listBillingEvents } from "../../events";
import { requeueStaleStripeEvents, runStripeEventJob } from "./events";
import { createStripeClient } from "./gateway";
import { createStripeAccount } from "./account";
import { ingestStripeWebhook } from "./ingest";
import { saveStripeApiKey, stripeConnectionView } from "./setup";

let webhookVerifier: ReturnType<typeof createStripeClient> | undefined;

export const stripeConnector = {
  ...billingProviderInfo("stripe"),
  async connection(db, env) {
    const [state, eventCount, credentials] = await Promise.all([
      stripeConfigStore.readState(db),
      db.$count(billingEvents, eq(billingEvents.provider, "stripe")),
      env ? readStripeCredentials(db, env) : null,
    ]);
    const apiKey = credentials?.apiKey ?? null;
    const { permissions } = state ? extractStripePermissions(state.config) : { permissions: null };
    const keyValid = permissions?.keyValid === true;
    return {
      connected: Boolean(apiKey || state?.hasSecrets || keyValid),
      // A received event proves the webhook as well as the endpoint probe does (and works with
      // `stripe listen` locally, where no endpoint exists to probe).
      verified: keyValid && (permissions?.webhookVerified === true || eventCount > 0),
      mode:
        apiKey?.startsWith("rk_test_") || apiKey?.startsWith("sk_test_")
          ? "sandbox"
          : apiKey?.startsWith("rk_live_") || apiKey?.startsWith("sk_live_")
            ? "live"
            : (state?.mode ?? "live"),
    };
  },
  admin: {
    async view({ db, env, appUrl, canEdit }) {
      const { account, credentials } = await getStripe({ db, env: { ...env, APP_URL: appUrl } });
      // The first visit runs the read-only check, so the page never asks for what it can find out.
      if (account && !(await readStripePermissions(db)).checkedAt) {
        await checkStripe(db, account).catch((error: unknown) => {
          console.warn("[stripe] first permission check failed", error);
        });
      }
      const [[config], permission, catalog] = await Promise.all([
        db.select({ businessName: settings.businessName }).from(settings),
        readStripePermissions(db),
        listWebCatalog(db, "stripe"),
      ]);
      return {
        connection: stripeConnectionView(appUrl, credentials, canEdit),
        appUrl,
        businessName: config?.businessName ?? "",
        webhookUrl: stripeWebhookUrl(appUrl),
        requiredEvents: HANDLED_STRIPE_EVENTS,
        apiKeyConfigured: credentials.apiKey !== null,
        webhookSecretConfigured: credentials.webhookSecret !== null,
        permissions: permission.permissions,
        checkedAt: permission.checkedAt,
        catalog,
      };
    },
    /** Validates the restricted key, stores it encrypted and creates the webhook endpoint. */
    save: configSave(stripeKeyInput, async ({ db, env, appUrl }, input, actorUserId) => {
      const webhookUrl = stripeWebhookUrl(appUrl);
      try {
        const account = createStripeAccount(createStripeClient(input.apiKey), webhookUrl);
        const outcome = await saveStripeApiKey(
          { db, env, webhookUrl, accountFor: () => account },
          { apiKey: input.apiKey, actorUserId },
        );
        // Best effort: product filters and the onboarding count are ready at once.
        await importCatalog(db, account, actorUserId).catch(() => {});
        return outcome;
      } finally {
        invalidateStripe();
      }
    }),
    /** The read-only permission probe (it also records which grants the key has). */
    async test({ db, env, appUrl }) {
      const { account } = await getStripe({ db, env: { ...env, APP_URL: appUrl } });
      if (!account) throw new ServiceError("stripe_not_configured", "No Stripe key is set");
      return checkStripe(db, account);
    },
  },
  events: {
    list: (db, limit) => listBillingEvents(db, "stripe", limit),
    async retry({ jobs }, eventId) {
      await jobs.send(QUEUES.stripeEvent, { eventId });
    },
  },
  webhook: {
    rateLimit: "stripeWebhook",
    async ingest({ request, db, env, jobs }) {
      const credentials = await readStripeCredentials(db, env);
      webhookVerifier ??= createStripeClient("sk_unconfigured");
      return ingestStripeWebhook({
        request,
        stripe: webhookVerifier,
        webhookSecret: credentials.webhookSecret ?? undefined,
        db,
        jobs,
      });
    },
  },
  inbox: {
    queue: QUEUES.stripeEvent,
    process: (deps, data) => runStripeEventJob(deps, data),
    requeueStale: (deps) => requeueStaleStripeEvents(deps),
    // A processed payment or refund emails the partner and sends any sale notification.
    followUps: [QUEUES.notification, QUEUES.webhookDelivery],
  },
  async promotionCodes({ db, env }) {
    return (await getStripe({ db, env })).account;
  },
} satisfies BillingConnector<StripeCredentialEnv>;
