import { createServerFn } from "@tanstack/react-start";
import { requireOwner } from "../../../auth/session.server";
import { getContext } from "../../../context";
import {
  billingSetupAction,
  saveConfigAction,
  syncNowAction,
  testConnectionAction,
} from "../../../provider-actions";
import { appStoreConnector } from "./connector";
import { appStoreConfigInput } from "./schema";
import { listAppleApps } from "./setup";

// The App Store setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`), then what only the App Store has. Disconnecting is shared by id
// (`fns/providers.ts`).

export const getAppStoreSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(appStoreConnector),
);

export const saveAppStoreConfigFn = createServerFn({ method: "POST" })
  .validator(appStoreConfigInput)
  .handler(({ data }) => saveConfigAction(appStoreConnector.admin.save, data));

export const testAppStoreConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(appStoreConnector.admin),
);

export const syncAppStoreHistoryFn = createServerFn({ method: "POST" }).handler(() =>
  syncNowAction(appStoreConnector),
);

/** Apps the App Store Connect API key can see, to pick the bundle id. */
export const listAppleAppsFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return listAppleApps(ctx.db, ctx.env);
});
