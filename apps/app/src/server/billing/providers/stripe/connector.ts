import type { BillingConnector } from "../../connector";
import { settings, stripeEvents } from "../../../db/schema/index";
import { readStripeCredentials } from "./credentials";

export const stripeConnector = {
  id: "stripe",
  defaultPlatforms: ["web"],
  tracking: "web",
  async connection(db, env) {
    const [[config], eventCount, credentials] = await Promise.all([
      db.select().from(settings).limit(1),
      db.$count(stripeEvents),
      env ? readStripeCredentials(db, env) : null,
    ]);
    const apiKey = credentials?.apiKey ?? null;
    const keyValid = config?.stripePermissions?.keyValid === true;
    return {
      connected: Boolean(apiKey || config?.stripeApiKeyEncrypted || keyValid),
      // A received event proves the webhook as well as the endpoint probe does (and works with
      // `stripe listen` locally, where no endpoint exists to probe).
      verified: keyValid && (config?.stripePermissions?.webhookVerified === true || eventCount > 0),
      mode: apiKey?.startsWith("rk_test_") || apiKey?.startsWith("sk_test_") ? "sandbox" : "live",
    };
  },
} satisfies BillingConnector;
