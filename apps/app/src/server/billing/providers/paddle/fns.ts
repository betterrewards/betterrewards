import { createServerFn } from "@tanstack/react-start";
import {
  billingSetupAction,
  saveConfigAction,
  testConnectionAction,
} from "../../../provider-actions";
import { requireStaff } from "../../../auth/session.server";
import { getContext } from "../../../context";
import { paddleConnector } from "./connector";
import { importPaddleCatalogFromCredentials } from "./setup";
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

/** Imports Paddle's products and prices programs can be limited to. */
export const importPaddleCatalogFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireStaff();
  const ctx = getContext();
  return importPaddleCatalogFromCredentials(ctx.db, ctx.env);
});
