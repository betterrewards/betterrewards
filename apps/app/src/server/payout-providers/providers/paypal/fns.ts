import { createServerFn } from "@tanstack/react-start";
import { saveConfigAction } from "../../../provider-actions";
import { paypalProvider } from "./provider";
import { payPalConfigInput } from "./schema";

// The PayPal channel card's server function: the shared save action over this module (see
// `provider-actions.ts`). Testing and disconnecting are shared by id (`fns/providers.ts`).

export const savePayPalConfigFn = createServerFn({ method: "POST" })
  .validator(payPalConfigInput)
  .handler(({ data }) => saveConfigAction(paypalProvider.admin.save, data));
