import { createServerFn } from "@tanstack/react-start";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { ServiceError } from "../../../services/errors";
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

/** Imports Creem's products and prices; added with its API client. */
export const importCreemCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  throw new ServiceError(
    "not_implemented",
    "Creem catalog import is added with its API client",
    501,
  );
});
