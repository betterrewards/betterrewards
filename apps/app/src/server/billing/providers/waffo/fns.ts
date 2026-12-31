import { createServerFn } from "@tanstack/react-start";
import {
  adminDeps,
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { waffoConnector } from "./connector";
import { waffoConfigInput } from "./schema";
import { importWaffoCatalogForDeps } from "./setup";

// The Waffo Pancake setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getWaffoSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(waffoConnector),
);

export const saveWaffoConfigFn = createServerFn({ method: "POST" })
  .validator(waffoConfigInput)
  .handler(({ data }) => saveConfigAction(waffoConnector.admin.save, data));

export const testWaffoConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(waffoConnector.admin),
);

/** Imports the store's products and prices into the shared catalog (owner only). */
export const importWaffoCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const deps = await adminDeps("owner");
  return importWaffoCatalogForDeps({ db: deps.db, env: deps.env });
});
