import { createServerFn } from "@tanstack/react-start";
import { requireOwner } from "../../../auth/session.server";
import { getContext } from "../../../context";
import {
  billingSetupAction,
  saveConfigAction,
  syncNowAction,
  testConnectionAction,
} from "../../../provider-actions";
import { appleIapConnector } from "./connector";
import { appleIapConfigInput } from "./schema";
import { listAppleApps } from "./setup";

// The App Store setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`), then what only the App Store has. Disconnecting is shared by id
// (`fns/providers.ts`).

export const getAppleIapSetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(appleIapConnector),
);

export const saveAppleIapConfigFn = createServerFn({ method: "POST" })
  .validator(appleIapConfigInput)
  .handler(({ data }) => saveConfigAction(appleIapConnector.admin.save, data));

export const testAppleIapConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(appleIapConnector.admin),
);

export const syncAppleIapHistoryFn = createServerFn({ method: "POST" }).handler(() =>
  syncNowAction(appleIapConnector),
);

/** Apps the App Store Connect API key can see, to pick the bundle id. */
export const listAppleAppsFn = createServerFn({ method: "POST" }).handler(async () => {
  await requireOwner();
  const ctx = getContext();
  return listAppleApps(ctx.db, ctx.env);
});
