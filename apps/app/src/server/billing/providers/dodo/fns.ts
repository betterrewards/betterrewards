import { createServerFn } from "@tanstack/react-start";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { ServiceError } from "../../../services/errors";
import { dodoConnector } from "./connector";
import { dodoConfigInput } from "./schema";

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

/** Imports Dodo Payments' products and prices; added with its API client. */
export const importDodoCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  throw new ServiceError(
    "not_implemented",
    "Dodo Payments catalog import is added with its API client",
    501,
  );
});
