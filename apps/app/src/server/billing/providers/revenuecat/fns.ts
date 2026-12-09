import { createServerFn } from "@tanstack/react-start";
import { billingSetupAction, saveConfigAction } from "../../../provider-actions";
import { revenueCatConnector } from "./connector";
import { revenueCatConfigInput } from "./schema";

// The RevenueCat setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getRevenueCatSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(revenueCatConnector),
);

export const saveRevenueCatConfigFn = createServerFn({ method: "POST" })
  .validator(revenueCatConfigInput)
  .handler(({ data }) => saveConfigAction(revenueCatConnector.admin.save, data));
