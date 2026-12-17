import { createServerFn } from "@tanstack/react-start";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { ServiceError } from "../../../services/errors";
import { paddleConnector } from "./connector";
import { paddleConfigInput } from "./schema";

// The Paddle setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getPaddleSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(paddleConnector),
);

export const savePaddleConfigFn = createServerFn({ method: "POST" })
  .validator(paddleConfigInput)
  .handler(({ data }) => saveConfigAction(paddleConnector.admin.save, data));

export const testPaddleConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(paddleConnector.admin),
);

/** Imports Paddle's products and prices; added with its API client. */
export const importPaddleCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  throw new ServiceError(
    "not_implemented",
    "Paddle catalog import is added with its API client",
    501,
  );
});
