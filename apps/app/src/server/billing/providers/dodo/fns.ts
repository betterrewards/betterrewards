import { createServerFn } from "@tanstack/react-start";
import {
  adminDeps,
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { dodoConnector } from "./connector";
import { dodoConfigInput } from "./schema";
import { importDodoCatalogForDeps } from "./setup";

// The Dodo Payments setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getDodoSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(dodoConnector),
);

export const saveDodoConfigFn = createServerFn({ method: "POST" })
  .validator(dodoConfigInput)
  .handler(({ data }) => saveConfigAction(dodoConnector.admin.save, data));

export const testDodoConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(dodoConnector.admin),
);

/** Imports Dodo Payments' products and prices into the shared catalog (owner only). */
export const importDodoCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  const deps = await adminDeps("owner");
  return importDodoCatalogForDeps({ db: deps.db, env: deps.env }, deps.userId);
});
