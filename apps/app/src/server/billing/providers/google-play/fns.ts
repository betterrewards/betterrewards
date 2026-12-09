import { createServerFn } from "@tanstack/react-start";
import {
  billingSetupAction,
  saveConfigAction,
  syncNowAction,
  testConnectionAction,
} from "../../../provider-actions";
import { googlePlayConnector } from "./connector";
import { googlePlayConfigInput } from "./schema";

// The Google Play setup page's server functions: the shared actions over this connector (see
// `provider-actions.ts`). Disconnecting is shared by id (`fns/providers.ts`).

export const getGooglePlaySetupFn = createServerFn({ method: "GET" }).handler(() =>
  billingSetupAction(googlePlayConnector),
);

export const saveGooglePlayConfigFn = createServerFn({ method: "POST" })
  .validator(googlePlayConfigInput)
  .handler(({ data }) => saveConfigAction(googlePlayConnector.admin.save, data));

export const testGooglePlayConnectionFn = createServerFn({ method: "POST" }).handler(() =>
  testConnectionAction(googlePlayConnector.admin),
);

export const syncGooglePlayFn = createServerFn({ method: "POST" }).handler(() =>
  syncNowAction(googlePlayConnector),
);
