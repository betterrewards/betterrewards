import { createServerFn } from "@tanstack/react-start";
import { requireStaff } from "../../../auth/session.server";
import { getContext } from "../../../context";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { ServiceError } from "../../../services/errors";
import { importCreemCatalog } from "./catalog";
import { createCreemClient } from "./client";
import { creemCredentials, creemEffectiveMode } from "./config";
import { creemConnector } from "./connector";
import { creemConfigInput } from "./schema";

// The Creem setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getCreemSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(creemConnector),
);

export const saveCreemConfigFn = createServerFn({ method: "POST" })
  .validator(creemConfigInput)
  .handler(({ data }) => saveConfigAction(creemConnector.admin.save, data));

export const testCreemConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(creemConnector.admin),
);

/** Imports Creem's products and price versions into the shared web catalog. */
export const importCreemCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  const credentials = await creemCredentials.read(ctx.db, ctx.env);
  if (!credentials.apiKey) {
    throw new ServiceError("not_configured", "No Creem API key is configured", 400);
  }
  const client = createCreemClient({
    apiKey: credentials.apiKey,
    mode: creemEffectiveMode(credentials),
  });
  return importCreemCatalog(ctx.db, client);
});
