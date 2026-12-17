import { createServerFn } from "@tanstack/react-start";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { ServiceError } from "../../../services/errors";
import { polarConnector } from "./connector";
import { polarConfigInput } from "./schema";

// The Polar setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getPolarSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(polarConnector),
);

export const savePolarConfigFn = createServerFn({ method: "POST" })
  .validator(polarConfigInput)
  .handler(({ data }) => saveConfigAction(polarConnector.admin.save, data));

export const testPolarConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(polarConnector.admin),
);

/** Imports Polar's products and prices; added with its API client. */
export const importPolarCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  throw new ServiceError(
    "not_implemented",
    "Polar catalog import is added with its API client",
    501,
  );
});
